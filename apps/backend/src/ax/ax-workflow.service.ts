import { Inject, Injectable, Optional } from '@nestjs/common';
import type { GatewayUserContext } from '@basilos-ai/workbench-sdk';
import {
  applyBlueprintPatch,
  blueprintPatchOpSchema,
  blueprintToCanvasAndBusiness,
  canvasAndBusinessToBlueprint,
  computeVariableVisibility,
  workflowBlueprintSchema,
  type BlueprintPatchOp,
  type BlueprintTrigger,
  type WorkflowBlueprint,
} from '@workbench-workflow/contracts';
import { z } from 'zod';
import { ExecutionProjectionService } from '../executions/execution-projection.service.js';
import { ExecutionsService } from '../executions/executions.service.js';
import {
  WORKBENCH_PORT,
  type WorkbenchPort,
  type WorkbenchUserIdentity,
} from '../integrations/workbench/workbench.port.js';
import { TriggersService } from '../triggers/triggers.service.js';
import { WorkflowDelegationsService } from '../workflows/workflow-delegations.service.js';
import { WorkflowsService } from '../workflows/workflows.service.js';
import {
  buildAxDiagnostics,
  type AxNextStep,
  type AxResponse,
} from './ax-envelope.js';
import { AX_TEMPLATE_INDEX, getAxGuide } from './ax-guides.js';

const getWorkflowInputSchema = z
  .object({
    workflowId: z.string().uuid(),
    view: z.enum(['summary', 'blueprint', 'nodes']).default('blueprint'),
    nodeIds: z.array(z.string().min(1)).optional(),
  })
  .strict();

const saveBlueprintInputSchema = z
  .object({
    workflowId: z.string().uuid().optional(),
    expectedDraftRevision: z.number().int().nonnegative().optional(),
    dryRun: z.boolean().optional(),
    blueprint: workflowBlueprintSchema,
  })
  .strict();

const patchBlueprintInputSchema = z
  .object({
    workflowId: z.string().uuid(),
    expectedDraftRevision: z.number().int().nonnegative().optional(),
    dryRun: z.boolean().optional(),
    operations: z.array(blueprintPatchOpSchema).min(1),
  })
  .strict();

const publishWorkflowInputSchema = z
  .object({
    workflowId: z.string().uuid(),
    versionType: z.enum(['major', 'minor', 'patch']).optional(),
  })
  .strict();

const executeRunInputSchema = z
  .object({
    workflowId: z.string().uuid(),
    mode: z.enum(['test', 'production']).default('test'),
    input: z.record(z.string(), z.unknown()).default({}),
    testNodeId: z.string().min(1).optional(),
  })
  .strict();

const inspectRunInputSchema = z
  .object({
    runId: z.string().uuid(),
  })
  .strict();

/**
 * 面向 Workbench Agent 的高内聚 AX 服务：
 * - 一次聚合上下文（工作流摘要 + 可用 Agent + 模板）；
 * - 渐进式披露复杂节点规范；
 * - 声明式 Blueprint 转换、自动排版、语义 Patch 与自愈诊断信封。
 */
@Injectable()
export class AxWorkflowService {
  constructor(
    private readonly workflows: WorkflowsService,
    private readonly triggers: TriggersService,
    private readonly executions: ExecutionsService,
    private readonly projection: ExecutionProjectionService,
    @Inject(WORKBENCH_PORT) private readonly workbench: WorkbenchPort,
    @Optional() private readonly delegations?: WorkflowDelegationsService,
  ) {}

  async inspectContext(
    body: { keyword?: string } | undefined,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<
    AxResponse<{
      workflows: Array<{
        id: string;
        name: string;
        enabled: boolean;
        publishedVersionLabel: string | null;
        hasUnpublishedChanges: boolean;
        draftRevision: number;
        lastProductionRunStatus: string | null;
        editorUrl: string;
      }>;
      agents: Array<{ agentCode: string; name: string; description: string }>;
      agentCatalogAvailable: boolean;
      templates: typeof AX_TEMPLATE_INDEX;
    }>
  > {
    const keyword = body?.keyword?.trim().toLowerCase() ?? '';
    const allWorkflows = await this.workflows.list(currentUser);
    const filteredWorkflows = (
      keyword
        ? allWorkflows.filter((wf) => wf.name.toLowerCase().includes(keyword))
        : allWorkflows
    )
      .slice(0, 30)
      .map((wf) => ({
        id: wf.id,
        name: wf.name,
        enabled: wf.enabled,
        publishedVersionLabel: wf.publishedVersionLabel,
        hasUnpublishedChanges: wf.hasUnpublishedChanges,
        draftRevision: wf.draftRevision,
        lastProductionRunStatus: wf.lastProductionRun?.status ?? null,
        editorUrl: `/workflows/${wf.id}`,
      }));

    let agents: Array<{ agentCode: string; name: string; description: string }> = [];
    let agentCatalogAvailable = true;
    try {
      const list = await this.workbench.listAgents({ userContext });
      agents = list.map((a) => ({
        agentCode: a.id,
        name: a.name,
        description: a.description ?? '',
      }));
    } catch {
      agentCatalogAvailable = false;
    }

    return {
      ok: true,
      summary: `当前可见 ${filteredWorkflows.length} 条工作流、${
        agentCatalogAvailable ? `${agents.length} 个可用 Agent` : 'Agent 目录暂不可用'
      }、${AX_TEMPLATE_INDEX.length} 个内置模板。`,
      data: {
        workflows: filteredWorkflows,
        agents,
        agentCatalogAvailable,
        templates: AX_TEMPLATE_INDEX,
      },
      nextSteps: [
        {
          action: 'workflow.blueprint.save',
          reason: '直接提交声明式 Blueprint 创建或更新工作流草稿（自动排版与校验）',
        },
        {
          action: 'workflow.guide.get',
          reason: '如需循环、条件分支、并行或触发器示例，按需拉取对应主题规范',
          suggestedInput: { topic: 'templates' },
        },
      ],
    };
  }

  getGuide(body: { topic?: string } | undefined): AxResponse<ReturnType<typeof getAxGuide>> {
    const guide = getAxGuide(body?.topic);
    return {
      ok: true,
      summary: `已加载主题「${guide.topic}」：${guide.title}`,
      data: guide,
    };
  }

  async getWorkflow(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = getWorkflowInputSchema.parse(body ?? {});
    const detail = await this.workflows.get(input.workflowId, currentUser);
    const triggers = await this.triggers
      .listForWorkflow(input.workflowId, currentUser)
      .catch(() => []);

    const bpTriggers: BlueprintTrigger[] = triggers.map((t) => ({
      name: t.name,
      type: t.type,
      enabled: t.enabled,
      config: t.config,
    }));

    const blueprint = canvasAndBusinessToBlueprint({
      name: detail.name,
      canvas: detail.canvas,
      business: detail.business,
      triggers: bpTriggers,
    });

    const availableAgentCodes = await this.tryLoadAgentCodes(userContext);
    const diagnostics = buildAxDiagnostics({
      workflowId: detail.id,
      canvas: detail.canvas,
      business: detail.business,
      availableAgentCodes,
    });

    if (input.view === 'summary') {
      return {
        ok: true,
        summary: `工作流「${detail.name}」（v${detail.publishedVersionLabel ?? '未发布'}，草稿修订 #${detail.draftRevision}，共 ${detail.canvas.nodes.length} 个节点）。`,
        data: {
          workflowId: detail.id,
          name: detail.name,
          editorUrl: `/workflows/${detail.id}`,
          draftRevision: detail.draftRevision,
          publishedVersionLabel: detail.publishedVersionLabel,
          hasUnpublishedChanges: detail.hasUnpublishedChanges,
          enabled: detail.enabled,
          nodes: detail.canvas.nodes.map((n) => ({
            id: n.id,
            kind: n.kind,
            label: n.label,
            ...(n.parentId ? { parentId: n.parentId } : {}),
          })),
          triggers: bpTriggers.map((t) => ({ name: t.name, type: t.type, enabled: t.enabled })),
        },
        diagnostics,
      };
    }

    if (input.view === 'nodes') {
      const targetIds = new Set(input.nodeIds ?? []);
      const filteredNodes = targetIds.size > 0
        ? blueprint.nodes.filter((n) => targetIds.has(n.id))
        : blueprint.nodes;
      const visibilityMap = computeVariableVisibility(
        detail.canvas,
        detail.business,
      );
      const visibleVariablesByNode: Record<string, string[]> = {};
      for (const node of filteredNodes) {
        visibleVariablesByNode[node.id] = (visibilityMap[node.id] ?? []).map(
          (v) => v.token,
        );
      }
      return {
        ok: true,
        summary: `已返回工作流「${detail.name}」的 ${filteredNodes.length} 个节点详细配置及可见变量白名单。`,
        data: {
          workflowId: detail.id,
          name: detail.name,
          draftRevision: detail.draftRevision,
          nodes: filteredNodes,
          visibleVariablesByNode,
        },
        diagnostics,
      };
    }

    return {
      ok: true,
      summary: `已返回工作流「${detail.name}」的声明式蓝图（草稿修订 #${detail.draftRevision}）。`,
      data: {
        workflowId: detail.id,
        editorUrl: `/workflows/${detail.id}`,
        draftRevision: detail.draftRevision,
        publishedVersionLabel: detail.publishedVersionLabel,
        hasUnpublishedChanges: detail.hasUnpublishedChanges,
        blueprint,
      },
      diagnostics,
      nextSteps: [
        {
          action: 'workflow.blueprint.patch',
          reason: '局部调整节点、连线或触发器时使用 patch，无需重传整张蓝图',
          suggestedInput: {
            workflowId: detail.id,
            expectedDraftRevision: detail.draftRevision,
          },
        },
      ],
    };
  }

  async saveBlueprint(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = saveBlueprintInputSchema.parse(body ?? {});
    const converted = blueprintToCanvasAndBusiness(input.blueprint);
    const availableAgentCodes = await this.tryLoadAgentCodes(userContext);
    const diagnostics = buildAxDiagnostics({
      workflowId: input.workflowId ?? '00000000-0000-4000-8000-000000000000',
      canvas: converted.canvas,
      business: converted.business,
      availableAgentCodes,
    });

    if (input.dryRun) {
      return {
        ok: diagnostics.canPublish,
        summary: diagnostics.canPublish
          ? `蓝图「${converted.name}」预检通过（${converted.canvas.nodes.length} 个节点），可直接落库保存。`
          : `蓝图「${converted.name}」预检发现 ${diagnostics.errorCount} 个问题，请按 diagnostics.errors.fixHint 修复后保存。`,
        data: {
          dryRun: true,
          name: converted.name,
          nodeCount: converted.canvas.nodes.length,
          edgeCount: converted.canvas.edges.length,
        },
        diagnostics,
      };
    }

    let workflowId = input.workflowId;
    let draftRevision: number;
    let created = false;

    if (!workflowId) {
      const createdRow = await this.workflows.create(
        {
          name: converted.name,
          canvas: converted.canvas,
          business: converted.business,
        },
        currentUser,
      );
      workflowId = createdRow.id;
      draftRevision = createdRow.draftRevision;
      created = true;
    } else {
      const saved = await this.workflows.saveDraft(
        workflowId,
        {
          name: converted.name,
          canvas: converted.canvas,
          business: converted.business,
          ...(input.expectedDraftRevision !== undefined
            ? { expectedDraftRevision: input.expectedDraftRevision }
            : {}),
        },
        currentUser,
      );
      draftRevision = saved.draftRevision;
    }

    if (input.blueprint.triggers !== undefined) {
      await this.syncTriggers(workflowId, converted.triggers, currentUser);
    }

    return {
      ok: true,
      summary: `${created ? '已创建并自动排版' : '已更新并自动排版'}工作流草稿「${converted.name}」（${converted.canvas.nodes.length} 个节点，${diagnostics.canPublish ? '校验通过可发布' : `存在 ${diagnostics.errorCount} 个待修复项`}）。`,
      data: {
        workflowId,
        name: converted.name,
        created,
        draftRevision,
        editorUrl: `/workflows/${workflowId}`,
        nodeCount: converted.canvas.nodes.length,
        edgeCount: converted.canvas.edges.length,
      },
      diagnostics,
      nextSteps: this.buildPostSaveNextSteps(workflowId, draftRevision, diagnostics.canPublish, converted.triggers),
    };
  }

  async patchBlueprint(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = patchBlueprintInputSchema.parse(body ?? {});
    const detail = await this.workflows.get(input.workflowId, currentUser);
    const currentTriggers = await this.triggers
      .listForWorkflow(input.workflowId, currentUser)
      .catch(() => []);

    const currentBlueprint = canvasAndBusinessToBlueprint({
      name: detail.name,
      canvas: detail.canvas,
      business: detail.business,
      triggers: currentTriggers.map((t) => ({
        name: t.name,
        type: t.type,
        enabled: t.enabled,
        config: t.config,
      })),
    });

    const nextBlueprint = applyBlueprintPatch(
      currentBlueprint,
      input.operations as BlueprintPatchOp[],
    );
    const converted = blueprintToCanvasAndBusiness(nextBlueprint);
    const availableAgentCodes = await this.tryLoadAgentCodes(userContext);
    const diagnostics = buildAxDiagnostics({
      workflowId: detail.id,
      canvas: converted.canvas,
      business: converted.business,
      availableAgentCodes,
    });

    if (input.dryRun) {
      return {
        ok: diagnostics.canPublish,
        summary: diagnostics.canPublish
          ? `补丁预检通过，应用后共 ${converted.canvas.nodes.length} 个节点。`
          : `补丁预检发现 ${diagnostics.errorCount} 个阻塞项，请按 diagnostics.errors.fixHint 调整。`,
        data: {
          dryRun: true,
          workflowId: detail.id,
          appliedOps: input.operations.length,
        },
        diagnostics,
      };
    }

    const saved = await this.workflows.saveDraft(
      detail.id,
      {
        name: converted.name,
        canvas: converted.canvas,
        business: converted.business,
        expectedDraftRevision: input.expectedDraftRevision ?? detail.draftRevision,
      },
      currentUser,
    );

    const hasTriggerOps = input.operations.some(
      (op) => op.op === 'upsert_trigger' || op.op === 'remove_trigger',
    );
    if (hasTriggerOps) {
      await this.syncTriggers(detail.id, converted.triggers, currentUser);
    }

    return {
      ok: true,
      summary: `已应用 ${input.operations.length} 项增量修改并重新自动排版（草稿修订 #${saved.draftRevision}，${diagnostics.canPublish ? '校验通过' : `存在 ${diagnostics.errorCount} 个待修复项`}）。`,
      data: {
        workflowId: detail.id,
        name: converted.name,
        draftRevision: saved.draftRevision,
        editorUrl: `/workflows/${detail.id}`,
        nodeCount: converted.canvas.nodes.length,
        edgeCount: converted.canvas.edges.length,
      },
      diagnostics,
      nextSteps: this.buildPostSaveNextSteps(detail.id, saved.draftRevision, diagnostics.canPublish, converted.triggers),
    };
  }

  async publishWorkflow(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = publishWorkflowInputSchema.parse(body ?? {});
    const detail = await this.workflows.get(input.workflowId, currentUser);
    const availableAgentCodes = await this.tryLoadAgentCodes(userContext);
    const diagnostics = buildAxDiagnostics({
      workflowId: detail.id,
      canvas: detail.canvas,
      business: detail.business,
      availableAgentCodes,
    });

    if (!diagnostics.canPublish) {
      return {
        ok: false,
        summary: `工作流「${detail.name}」存在 ${diagnostics.errorCount} 个阻断错误，暂不可发布。`,
        data: {
          workflowId: detail.id,
          editorUrl: `/workflows/${detail.id}`,
        },
        diagnostics,
        nextSteps: [
          {
            action: 'workflow.blueprint.patch',
            reason: '根据 diagnostics.errors.fixHint 修复后重试发布',
            suggestedInput: {
              workflowId: detail.id,
              expectedDraftRevision: detail.draftRevision,
            },
          },
        ],
      };
    }

    const published = await this.workflows.publish(
      detail.id,
      currentUser,
      { versionType: input.versionType ?? 'patch' },
    );

    const triggers = await this.triggers
      .listForWorkflow(detail.id, currentUser)
      .catch(() => []);
    const hasAutoTrigger = triggers.some(
      (t) => t.type === 'schedule' || t.type === 'webhook',
    );
    let delegationReady = true;
    if (hasAutoTrigger && this.delegations) {
      const delState = await this.delegations
        .getStatus(detail.id, currentUser)
        .catch(() => null);
      delegationReady = delState?.delegation?.status === 'approved';
    }

    const extraWarnings = [...diagnostics.warnings];
    const nextSteps: AxNextStep[] = [
      {
        action: 'workflow.run.execute',
        reason: '可试跑或正式运行一次以验证全链路效果',
        when: '用户希望立即验证时',
        suggestedInput: { workflowId: detail.id, mode: 'production', input: {} },
      },
    ];

    if (hasAutoTrigger && !delegationReady) {
      extraWarnings.push({
        severity: 'warning',
        code: 'BACKGROUND_DELEGATION_REQUIRED',
        message: '该工作流配置了定时或 Webhook 触发器，但尚未完成后台离线委托授权',
        fixHint: '请引导用户打开工作流编辑页，在右侧属性面板点击「申请后台授权」确认一次。',
      });
      nextSteps.unshift({
        action: 'user.manual_action',
        reason: '提示用户在编辑器页面点击「申请后台授权」，否则定时/Webhook 后台运行会被拒绝',
      });
    }

    return {
      ok: true,
      summary: `工作流「${detail.name}」已成功发布为 v${published.versionLabel}。`,
      data: {
        workflowId: detail.id,
        name: detail.name,
        publishedVersion: published.version,
        publishedVersionLabel: published.versionLabel,
        editorUrl: `/workflows/${detail.id}`,
      },
      diagnostics: {
        ...diagnostics,
        warnings: extraWarnings,
        warningCount: extraWarnings.length,
      },
      nextSteps,
    };
  }

  async executeRun(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = executeRunInputSchema.parse(body ?? {});
    const run =
      input.mode === 'production'
        ? await this.executions.startRun(
            input.workflowId,
            { input: input.input },
            { source: 'manual' },
            currentUser,
          )
        : await this.executions.startDraftTestRun(
            input.workflowId,
            {
              input: input.input,
              ...(input.testNodeId ? { nodeId: input.testNodeId } : {}),
            },
            currentUser,
          );

    return {
      ok: true,
      summary: `已启动${input.mode === 'production' ? '正式运行' : '草稿试跑'}，runId=${run.runId}（已提交引擎调度）。`,
      data: {
        runId: run.runId,
        workflowId: run.workflowId,
        mode: input.mode,
        status: 'RUNNING',
        executionUrl: `/executions?runId=${run.runId}`,
      },
      nextSteps: [
        {
          action: 'workflow.run.inspect',
          reason: '轮询或查看本次运行的节点执行明细、输出与异常诊断',
          suggestedInput: { runId: run.runId },
        },
      ],
    };
  }

  async inspectRun(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = inspectRunInputSchema.parse(body ?? {});
    const run = await this.projection.getRun(input.runId, currentUser);

    const tasks = run.tasks.map((t) => ({
      nodeId: t.referenceTaskName,
      taskType: t.taskType,
      status: t.status,
      ...(t.reasonForIncompletion ? { error: t.reasonForIncompletion } : {}),
      ...(t.outputData && Object.keys(t.outputData).length > 0
        ? { output: t.outputData }
        : {}),
    }));

    const nextSteps: AxNextStep[] = [];
    if (run.status === 'WAITING_HUMAN' && run.pendingIntervention) {
      nextSteps.push({
        action: 'user.manual_action',
        reason: `流程正在等待人工确认：「${run.pendingIntervention.question}」，请提醒用户在站内信或执行详情中完成确认。`,
      });
    } else if (['FAILED', 'TIMED_OUT'].includes(run.status)) {
      nextSteps.push({
        action: 'workflow.blueprint.patch',
        reason: '根据失败节点错误信息调整指令、输出字段或变量引用后重新试跑',
        suggestedInput: { workflowId: run.workflowId },
      });
    }

    return {
      ok: !['FAILED', 'TIMED_OUT'].includes(run.status),
      summary: `运行 ${run.runId} 当前状态为 ${run.status}（共 ${tasks.length} 个步骤）。`,
      data: {
        runId: run.runId,
        workflowId: run.workflowId,
        workflowName: run.workflowName,
        kind: run.kind,
        status: run.status,
        output: run.output,
        reasonForIncompletion: run.reasonForIncompletion,
        pendingIntervention: run.pendingIntervention ?? null,
        tasks,
        executionUrl: `/executions?runId=${run.runId}`,
      },
      nextSteps,
    };
  }

  private async tryLoadAgentCodes(
    userContext?: GatewayUserContext | null,
  ): Promise<string[] | null> {
    try {
      const agents = await this.workbench.listAgents({ userContext });
      return agents.map((a) => a.id);
    } catch {
      return null;
    }
  }

  private async syncTriggers(
    workflowId: string,
    desired: BlueprintTrigger[],
    currentUser?: WorkbenchUserIdentity,
  ): Promise<void> {
    const existing = await this.triggers.listForWorkflow(workflowId, currentUser);
    const existingByName = new Map(existing.map((t) => [t.name, t]));
    const desiredNames = new Set(desired.map((t) => t.name));

    for (const old of existing) {
      if (!desiredNames.has(old.name)) {
        await this.triggers.remove(old.id, currentUser);
      }
    }

    for (const trig of desired) {
      const match = existingByName.get(trig.name);
      if (match) {
        await this.triggers.update(
          match.id,
          {
            name: trig.name,
            config: trig.config,
            enabled: trig.enabled ?? false,
          },
          currentUser,
        );
      } else {
        await this.triggers.create(
          workflowId,
          {
            name: trig.name,
            type: trig.type,
            config: trig.config,
            enabled: trig.enabled ?? false,
          },
          currentUser,
        );
      }
    }
  }

  private buildPostSaveNextSteps(
    workflowId: string,
    draftRevision: number,
    canPublish: boolean,
    triggers: BlueprintTrigger[],
  ): AxNextStep[] {
    if (!canPublish) {
      return [
        {
          action: 'workflow.blueprint.patch',
          reason: '存在校验阻断项，请按 diagnostics.errors.fixHint 增量修复',
          suggestedInput: { workflowId, expectedDraftRevision: draftRevision },
        },
      ];
    }
    const steps: AxNextStep[] = [
      {
        action: 'workflow.run.execute',
        reason: '可在发布前用草稿模式试跑验证效果',
        when: '用户要求测试或需要验证时',
        suggestedInput: { workflowId, mode: 'test', input: {} },
      },
      {
        action: 'workflow.publish',
        reason: '发布为正式版本（默认仅在用户明确要求发布时调用）',
        when: '仅当用户明确要求立即发布上线时',
        suggestedInput: { workflowId, versionType: 'patch' },
      },
    ];
    if (triggers.some((t) => t.type === 'schedule' || t.type === 'webhook')) {
      steps.push({
        action: 'user.manual_action',
        reason: '提醒用户在工作流编辑页点击「申请后台授权」，以允许定时/Webhook 离线运行',
      });
    }
    return steps;
  }
}
