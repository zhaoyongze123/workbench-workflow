import { Inject, Injectable } from '@nestjs/common';
import {
  collectReferencedAgentCodes,
  type EditorCanvasDocument,
  type WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts';
import { eq, isNull } from 'drizzle-orm';
import { DATABASE, type Database } from '../common/database/database.module.js';
import { workflows } from '../common/database/schema.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';

@Injectable()
export class AgentReferencesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(
    agentCode: string | undefined,
    currentUser?: WorkbenchUserIdentity,
  ) {
    // 批量读取当前用户可见的工作流，避免逐 Agent 或逐工作流查询产生 N+1。
    const query = this.db
      .select({
        id: workflows.id,
        name: workflows.name,
        canvas: workflows.canvas,
        business: workflows.businessConfig,
        publishedSnapshot: workflows.publishedSnapshot,
        publishedVersion: workflows.publishedVersion,
        versionLabel: workflows.publishedVersionLabel,
        enabled: workflows.enabled,
      })
      .from(workflows);
    const rows = currentUser
      ? await query.where(eq(workflows.ownerUserId, currentUser.userId))
      : await query.where(isNull(workflows.ownerUserId));

    const references = rows.flatMap((workflow) => {
      const stages: Array<{
        source: 'draft' | 'published';
        version: number | null;
        business: WorkbenchBusinessConfig;
        canvas: EditorCanvasDocument;
      }> = [
        {
          source: 'draft',
          version: null,
          business: workflow.business,
          canvas: workflow.canvas,
        },
      ];
      if (workflow.publishedVersion !== null && workflow.publishedSnapshot) {
        stages.push({
          source: 'published',
          version: workflow.publishedVersion,
          business: workflow.publishedSnapshot.business,
          canvas: workflow.publishedSnapshot.canvas,
        });
      }

      return stages.flatMap((stage) => {
        const nodeLabels = new Map(
          stage.canvas.nodes.map((node) => [node.id, node.label]),
        );
        return collectReferencedAgentCodes(stage.business)
          .filter(
            (reference) => !agentCode || reference.agentCode === agentCode,
          )
          .map((reference) => ({
            agentCode: reference.agentCode,
            workflowId: workflow.id,
            workflowName: workflow.name,
            nodeId: reference.nodeId,
            nodeLabel: nodeLabels.get(reference.nodeId) ?? '未命名节点',
            source: stage.source,
            version: stage.version,
            versionLabel:
              stage.source === 'published' ? workflow.versionLabel : null,
            workflowEnabled: workflow.enabled,
          }));
      });
    });

    return {
      agentCode: agentCode ?? null,
      ownerScope: currentUser ? 'current-user' : 'unowned',
      references,
    };
  }
}
