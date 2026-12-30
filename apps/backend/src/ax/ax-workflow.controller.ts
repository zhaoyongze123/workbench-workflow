import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { ExposeApi } from '@basilos-ai/workbench-sdk/nestjs';
import type {
  BlueprintPatchOp,
  WorkflowBlueprint,
} from '@workbench-workflow/contracts';
import type { Request } from 'express';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';
import {
  WorkbenchOpenApiGuard,
  type WorkbenchOpenApiRequest,
} from '../integrations/workbench/workbench-openapi.guard.js';
import { WorkbenchSdkBridge } from '../integrations/workbench/workbench-sdk.bridge.js';
import { AxWorkflowService } from './ax-workflow.service.js';

class AxEnvelopeResponseDto {
  @ApiProperty({ description: '操作或预检是否成功' })
  ok!: boolean;

  @ApiProperty({ description: '一句话自然语言结论摘要' })
  summary!: string;

  @ApiProperty({ description: '结构化业务载荷', type: Object })
  data!: Record<string, unknown>;

  @ApiPropertyOptional({ description: '校验、自愈建议与变量白名单诊断', type: Object })
  diagnostics?: Record<string, unknown>;

  @ApiPropertyOptional({ description: '推荐的下一步操作列表', type: [Object] })
  nextSteps?: Array<Record<string, unknown>>;
}

class AxContextInspectDto {
  @ApiPropertyOptional({ description: '按工作流名称模糊筛选关键词' })
  keyword?: string;

  @ApiPropertyOptional({ description: '按 Agent 编码、名称或描述模糊筛选关键词' })
  agentKeyword?: string;

  @ApiPropertyOptional({ description: '每类最多返回条数（1~50，默认 20）' })
  limit?: number;
}

class AxGuideGetDto {
  @ApiPropertyOptional({
    description:
      '主题标识：overview | nodes.agent | nodes.loop | nodes.condition | nodes.parallel | nodes.supervisor | patch | triggers | templates | template:<id>',
  })
  topic?: string;
}

class AxWorkflowGetDto {
  @ApiProperty({ description: '工作流 UUID' })
  workflowId!: string;

  @ApiPropertyOptional({
    enum: ['summary', 'blueprint', 'nodes', 'readiness', 'diff', 'test_scope'],
    description:
      '分级投影视图：summary（摘要）/ blueprint（声明式蓝图）/ nodes（节点详情与可见变量）/ readiness（运行就绪检查）/ diff（草稿与正式版差异）/ test_scope（单步试跑上游范围）',
  })
  view?: 'summary' | 'blueprint' | 'nodes' | 'readiness' | 'diff' | 'test_scope';

  @ApiPropertyOptional({ type: [String], description: 'view=nodes 时指定节点 ID 列表（支持 start / end）' })
  nodeIds?: string[];

  @ApiPropertyOptional({ description: 'view=test_scope 时必填，目标单步试跑节点 ID' })
  testNodeId?: string;
}

class AxBlueprintSaveDto {
  @ApiPropertyOptional({ description: '更新已有工作流时传入；新建时省略' })
  workflowId?: string;

  @ApiPropertyOptional({ description: '更新已有工作流必填的乐观锁草稿修订号' })
  expectedDraftRevision?: number;

  @ApiPropertyOptional({ description: '为 true 时仅执行排版与编译校验，不落库' })
  dryRun?: boolean;

  @ApiPropertyOptional({
    description:
      '是否确认立即生效对线上已启用触发器的修改（默认 false；未确认时若修改已生效触发器将被阻断）',
  })
  applyLiveTriggerChanges?: boolean;

  @ApiPropertyOptional({
    description:
      '绑定确认预览时的触发器 SHA-256 指纹；applyLiveTriggerChanges=true 时必填以防等待确认期间覆盖线上触发器',
  })
  expectedTriggersFingerprint?: string;

  @ApiPropertyOptional({ description: '请求级幂等键（并发与重放防重）' })
  idempotencyKey?: string;

  @ApiProperty({ description: '声明式工作流蓝图（无需 x/y 坐标与 edge.id）', type: Object })
  blueprint!: WorkflowBlueprint;
}

class AxBlueprintPatchDto {
  @ApiProperty({ description: '工作流 UUID' })
  workflowId!: string;

  @ApiPropertyOptional({ description: '乐观锁草稿修订号' })
  expectedDraftRevision?: number;

  @ApiPropertyOptional({ description: '为 true 时仅预检补丁，不落库' })
  dryRun?: boolean;

  @ApiPropertyOptional({ description: '为 true 时重新全图排版；默认 false 保留原画布坐标' })
  relayout?: boolean;

  @ApiPropertyOptional({
    description:
      '是否确认立即生效对线上已启用触发器的修改（默认 false；未确认时若修改已生效触发器将被阻断）',
  })
  applyLiveTriggerChanges?: boolean;

  @ApiPropertyOptional({
    description:
      '绑定确认预览时的触发器 SHA-256 指纹；applyLiveTriggerChanges=true 时必填以防等待确认期间覆盖线上触发器',
  })
  expectedTriggersFingerprint?: string;

  @ApiPropertyOptional({ description: '请求级幂等键（并发与重放防重）' })
  idempotencyKey?: string;

  @ApiProperty({
    description: '增量语义操作数组（add_node / update_node / remove_node / connect / disconnect / rename / set_start / set_end / upsert_trigger / remove_trigger）',
    type: [Object],
  })
  operations!: BlueprintPatchOp[];
}

class AxWorkflowPublishDto {
  @ApiProperty({ description: '工作流 UUID' })
  workflowId!: string;

  @ApiPropertyOptional({ enum: ['major', 'minor', 'patch'], description: '语义版本升级级别，默认 patch' })
  bump?: 'major' | 'minor' | 'patch';

  @ApiPropertyOptional({ enum: ['major', 'minor', 'patch'], description: 'bump 的兼容别名' })
  versionType?: 'major' | 'minor' | 'patch';

  @ApiPropertyOptional({ description: '锁定发布时的预期草稿修订号' })
  expectedDraftRevision?: number;

  @ApiPropertyOptional({ description: '发布说明' })
  releaseNotes?: string;

  @ApiPropertyOptional({ description: '请求级幂等键（并发与重放防重）' })
  idempotencyKey?: string;
}

class AxRunExecuteDto {
  @ApiProperty({ description: '工作流 UUID' })
  workflowId!: string;

  @ApiPropertyOptional({ enum: ['test', 'production'], description: '运行模式：test（草稿试跑）或 production（正式运行）' })
  mode?: 'test' | 'production';

  @ApiPropertyOptional({ description: 'mode=production 时锁定目标正式版本号' })
  expectedVersion?: number;

  @ApiPropertyOptional({ description: '工作流启动输入参数对象', type: Object })
  input?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'mode=test 时可选指定单步试跑节点 ID（不可与 production 混用）' })
  testNodeId?: string;

  @ApiPropertyOptional({ description: '请求级幂等键（并发与重放防重）' })
  idempotencyKey?: string;
}

class AxRunListDto {
  @ApiPropertyOptional({ description: '按工作流 UUID 筛选' })
  workflowId?: string;

  @ApiPropertyOptional({ description: '按工作流名称、Run ID 或业务标识关键词检索' })
  keyword?: string;

  @ApiPropertyOptional({ description: '按运行状态筛选（如 RUNNING / WAITING_HUMAN / COMPLETED / FAILED / TIMED_OUT / UNSUCCESSFUL）' })
  status?: string;

  @ApiPropertyOptional({ enum: ['production', 'test'], description: '区分正式运行与草稿测试' })
  kind?: 'production' | 'test';

  @ApiPropertyOptional({ enum: ['manual', 'trigger', 'webhook', 'schedule', 'event', 'rerun', 'capability'], description: '触发来源' })
  source?: 'manual' | 'trigger' | 'webhook' | 'schedule' | 'event' | 'rerun' | 'capability';

  @ApiPropertyOptional({ description: '起始时间（ISO 8601）' })
  from?: string;

  @ApiPropertyOptional({ description: '结束时间（ISO 8601）' })
  to?: string;

  @ApiPropertyOptional({
    description: '是否附带触发受理记录用于诊断未产生 Run 的原因（查无 Run 时默认自动附带）',
  })
  includeTriggerRecords?: boolean;

  @ApiPropertyOptional({ description: '返回条数（1~50，默认 10）' })
  limit?: number;

  @ApiPropertyOptional({ description: '分页偏移量（默认 0）' })
  offset?: number;
}

class AxRunInspectDto {
  @ApiProperty({ description: '运行实例 UUID' })
  runId!: string;

  @ApiPropertyOptional({
    enum: ['summary', 'failures', 'nodes', 'artifacts', 'full'],
    description: '分级披露视图：summary（默认精简摘要）/ failures（失败节点诊断）/ nodes（指定节点明细）/ artifacts（业务产物列表）/ full（完整数据）',
  })
  view?: 'summary' | 'failures' | 'nodes' | 'artifacts' | 'full';

  @ApiPropertyOptional({ type: [String], description: 'view=nodes 时可选过滤节点 ID 列表' })
  nodeIds?: string[];
}

function resolveUserFromOpenApiReq(
  req: WorkbenchOpenApiRequest & Request,
): WorkbenchUserIdentity | undefined {
  const userId = req.workbenchActor?.userId();
  if (!userId) return undefined;
  return {
    userId,
    username: userId,
    roles: [],
    authSource: 'gateway_hmac',
  };
}

const AX_READ_SCOPE_META = {
  scope: 'workflow.ax.read',
  name: '读取工作流编排上下文与诊断信息',
  description: '读取当前用户可见工作流上下文、编排规范、分级蓝图、运行历史及诊断结果',
} as const;

const AX_WRITE_SCOPE_META = {
  scope: 'workflow.ax.write',
  name: '创建、修改与发布工作流',
  description: '通过声明式蓝图或增量补丁创建、修改并发布工作流',
} as const;

const AX_EXECUTE_SCOPE_META = {
  scope: 'workflow.ax.execute',
  name: '执行工作流（试跑或正式运行）',
  description: '启动草稿试跑或正式版运行并返回 runId',
} as const;

@ApiTags('ax-workflows')
@UseGuards(WorkbenchOpenApiGuard)
@Controller('open/ax/workflows')
export class AxWorkflowController {
  constructor(
    private readonly ax: AxWorkflowService,
    private readonly sdkBridge: WorkbenchSdkBridge,
  ) {}

  @Post('context')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    ...AX_READ_SCOPE_META,
    id: 'workflow.context.inspect',
    identities: ['user_delegated'],
    actionDisplayNames: {
      'zh-CN': '获取工作流编排上下文',
      'en-US': 'Inspect workflow authoring context',
    },
  })
  @ApiOperation({ summary: 'AX: 获取工作流上下文、可用 Agent 与内置模板' })
  @ApiOkResponse({ type: AxEnvelopeResponseDto })
  async inspectContext(
    @Body() body: AxContextInspectDto,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    const userContext = await this.sdkBridge.tryReadUserContext(req.headers);
    return this.ax.inspectContext(body, resolveUserFromOpenApiReq(req), userContext);
  }

  @Post('guide')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    ...AX_READ_SCOPE_META,
    id: 'workflow.guide.get',
    identities: ['user_delegated'],
    actionDisplayNames: {
      'zh-CN': '获取编排规范与模板',
      'en-US': 'Get workflow authoring guide',
    },
  })
  @ApiOperation({ summary: 'AX: 按主题渐进式披露节点规范与模板' })
  @ApiOkResponse({ type: AxEnvelopeResponseDto })
  getGuide(@Body() body: AxGuideGetDto) {
    return this.ax.getGuide(body);
  }

  @Post('get')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    ...AX_READ_SCOPE_META,
    id: 'workflow.get',
    identities: ['user_delegated'],
    actionDisplayNames: {
      'zh-CN': '分级查看工作流',
      'en-US': 'Get workflow blueprint, readiness, diff, or test scope',
    },
  })
  @ApiOperation({ summary: 'AX: 分级查看工作流结构、就绪检查、差异或试跑范围' })
  @ApiOkResponse({ type: AxEnvelopeResponseDto })
  async getWorkflow(
    @Body() body: AxWorkflowGetDto,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    const userContext = await this.sdkBridge.tryReadUserContext(req.headers);
    return this.ax.getWorkflow(body, resolveUserFromOpenApiReq(req), userContext);
  }

  @Post('blueprint/save')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    ...AX_WRITE_SCOPE_META,
    id: 'workflow.blueprint.save',
    identities: ['user_delegated'],
    actionDisplayNames: {
      'zh-CN': '保存工作流蓝图',
      'en-US': 'Save workflow blueprint',
    },
  })
  @ApiOperation({ summary: 'AX: 创建或更新工作流声明式蓝图（自动排版与校验）' })
  @ApiOkResponse({ type: AxEnvelopeResponseDto })
  async saveBlueprint(
    @Body() body: AxBlueprintSaveDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    const userContext = await this.sdkBridge.tryReadUserContext(req.headers);
    return this.ax.saveBlueprint(
      body,
      resolveUserFromOpenApiReq(req),
      userContext,
      idempotencyKey,
    );
  }

  @Post('blueprint/patch')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    ...AX_WRITE_SCOPE_META,
    id: 'workflow.blueprint.patch',
    identities: ['user_delegated'],
    actionDisplayNames: {
      'zh-CN': '增量修改工作流蓝图',
      'en-US': 'Patch workflow blueprint',
    },
  })
  @ApiOperation({ summary: 'AX: 局部增量修改工作流蓝图' })
  @ApiOkResponse({ type: AxEnvelopeResponseDto })
  async patchBlueprint(
    @Body() body: AxBlueprintPatchDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    const userContext = await this.sdkBridge.tryReadUserContext(req.headers);
    return this.ax.patchBlueprint(
      body,
      resolveUserFromOpenApiReq(req),
      userContext,
      idempotencyKey,
    );
  }

  @Post('publish')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    ...AX_WRITE_SCOPE_META,
    id: 'workflow.publish',
    identities: ['user_delegated'],
    actionDisplayNames: {
      'zh-CN': '发布工作流',
      'en-US': 'Publish workflow',
    },
  })
  @ApiOperation({ summary: 'AX: 校验并发布工作流正式版本' })
  @ApiOkResponse({ type: AxEnvelopeResponseDto })
  async publishWorkflow(
    @Body() body: AxWorkflowPublishDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    const userContext = await this.sdkBridge.tryReadUserContext(req.headers);
    return this.ax.publishWorkflow(
      body,
      resolveUserFromOpenApiReq(req),
      userContext,
      idempotencyKey,
    );
  }

  @Post('runs/execute')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    ...AX_EXECUTE_SCOPE_META,
    id: 'workflow.run.execute',
    identities: ['user_delegated'],
    actionDisplayNames: {
      'zh-CN': '执行工作流',
      'en-US': 'Execute workflow run',
    },
  })
  @ApiOperation({ summary: 'AX: 试跑草稿或启动正式运行' })
  @ApiOkResponse({ type: AxEnvelopeResponseDto })
  executeRun(
    @Body() body: AxRunExecuteDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    return this.ax.executeRun(
      body,
      resolveUserFromOpenApiReq(req),
      idempotencyKey,
    );
  }

  @Post('runs/list')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    ...AX_READ_SCOPE_META,
    id: 'workflow.run.list',
    identities: ['user_delegated'],
    actionDisplayNames: {
      'zh-CN': '检索历史运行记录',
      'en-US': 'List workflow runs',
    },
  })
  @ApiOperation({ summary: 'AX: 按工作流、业务标识、时间范围与状态检索历史运行记录' })
  @ApiOkResponse({ type: AxEnvelopeResponseDto })
  listRuns(
    @Body() body: AxRunListDto,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    return this.ax.listRuns(body, resolveUserFromOpenApiReq(req));
  }

  @Post('runs/inspect')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    ...AX_READ_SCOPE_META,
    id: 'workflow.run.inspect',
    identities: ['user_delegated'],
    actionDisplayNames: {
      'zh-CN': '诊断运行结果与产物',
      'en-US': 'Inspect workflow run and artifacts',
    },
  })
  @ApiOperation({ summary: 'AX: 分级诊断工作流运行状态、失败原因与业务产物' })
  @ApiOkResponse({ type: AxEnvelopeResponseDto })
  async inspectRun(
    @Body() body: AxRunInspectDto,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    const userContext = await this.sdkBridge.tryReadUserContext(req.headers);
    return this.ax.inspectRun(body, resolveUserFromOpenApiReq(req), userContext);
  }
}
