import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import type { Actor } from '@basilos-ai/workbench-sdk';
import { ExposeApi, WorkbenchActor } from '@basilos-ai/workbench-sdk/nestjs';
import type { Response as ExpressResponse } from 'express';
import {
  WorkbenchAuthGuard,
  type WorkbenchAuthenticatedRequest,
} from '../integrations/workbench/workbench-auth.guard.js';
import {
  MAX_ARTIFACT_FILES,
  MAX_ARTIFACT_TOTAL_BYTES,
  WorkflowArtifactsService,
  type UploadedMultipartFile,
} from './workflow-artifacts.service.js';

class FetchArtifactsRequestDto {
  @ApiProperty({
    type: [String],
    description: '上游节点归档产物引用 ref 列表（1–15 个）',
    example: ['art_0123456789abcdef0123456789abcdef'],
  })
  refs!: string[];
}

class UploadArtifactsBodyDto {
  @ApiPropertyOptional({ description: '关联的工作流运行 ID（与 workflowId 至少传一个）' })
  runId?: string;

  @ApiPropertyOptional({ description: '关联的工作流 ID（与 runId 至少传一个）' })
  workflowId?: string;

  @ApiPropertyOptional({ description: '来源节点 ID' })
  nodeId?: string;

  @ApiPropertyOptional({ description: '业务分类标签' })
  label?: string;
}

@ApiTags('open-artifacts')
@Controller('open/artifacts')
export class OpenArtifactsController {
  constructor(private readonly artifacts: WorkflowArtifactsService) {}

  @Post('fetch')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    id: 'workflow.fetchArtifact',
    scope: 'workflow.artifacts.read',
    identities: ['user_delegated'],
    name: '读取工作流文件产物原件',
    description:
      '按产物引用 ref 批量拉取上游节点归档的文件原件，通过 workbench_files_v1 协议交付至当前 Agent 沙箱',
    actionDisplayNames: {
      'zh-CN': '拉取工作流文件产物原件',
      'en-US': 'Fetch workflow artifacts',
    },
  })
  @ApiOperation({
    summary: 'OpenAPI Action: 拉取工作流归档文件原件（workbench_files_v1）',
  })
  fetchArtifacts(
    @Body() body: FetchArtifactsRequestDto,
    @WorkbenchActor() actor: Actor,
  ) {
    return this.artifacts.fetchArtifactsForAction({
      refs: Array.isArray(body?.refs) ? body.refs : [],
      actorUserId: actor?.userId(),
    });
  }

  @Post('upload')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FilesInterceptor('files', MAX_ARTIFACT_FILES, {
      limits: {
        fileSize: MAX_ARTIFACT_TOTAL_BYTES,
        files: MAX_ARTIFACT_FILES,
      },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['files'],
      properties: {
        runId: {
          type: 'string',
          description: '关联的工作流运行 ID（与 workflowId 至少传一个）',
        },
        workflowId: {
          type: 'string',
          description: '关联的工作流 ID（与 runId 至少传一个）',
        },
        nodeId: { type: 'string', description: '来源节点 ID' },
        label: { type: 'string', description: '业务分类标签' },
        files: {
          type: 'array',
          description: '待上传的文件原件列表（1–15 个，合计不超过 100 MiB）',
          items: { type: 'string', format: 'binary' },
        },
      },
    },
  })
  @ExposeApi({
    id: 'workflow.uploadArtifact',
    scope: 'workflow.artifacts.write',
    identities: ['user_delegated'],
    name: '上传工作流文件产物',
    description:
      '将 Agent 沙箱中的文件原件通过 multipart/form-data 上传至工作流对象存储并返回引用 ref',
    actionDisplayNames: {
      'zh-CN': '上传工作流文件产物',
      'en-US': 'Upload workflow artifacts',
    },
  })
  @ApiOperation({
    summary: 'OpenAPI Action: 通过 multipart/form-data 上传文件产物原件',
  })
  uploadArtifacts(
    @UploadedFiles() files: UploadedMultipartFile[] | undefined,
    @Body() body: UploadArtifactsBodyDto,
    @WorkbenchActor() actor: Actor,
  ) {
    return this.artifacts.uploadArtifactsFromAction({
      files: files ?? [],
      runId: body?.runId,
      workflowId: body?.workflowId,
      nodeId: body?.nodeId,
      label: body?.label,
      actorUserId: actor?.userId(),
    });
  }
}

@ApiTags('public-artifacts')
@Controller('public/artifacts')
export class PublicArtifactsController {
  constructor(private readonly artifacts: WorkflowArtifactsService) {}

  @Get(':ref/download')
  @ApiOperation({ summary: '公开短期签名下载归档产物（供 Workbench Runtime 拉取原件）' })
  async downloadSigned(
    @Param('ref') ref: string,
    @Query('exp') exp: string | undefined,
    @Query('sig') sig: string | undefined,
    @Res() res: ExpressResponse,
  ) {
    const file = await this.artifacts.openPublicSignedDownload(ref, exp, sig);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    );
    res.setHeader('Content-Length', String(file.sizeBytes));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    file.stream.pipe(res);
  }
}

@ApiTags('artifacts')
@UseGuards(WorkbenchAuthGuard)
@Controller('artifacts')
export class WorkflowArtifactsController {
  constructor(private readonly artifacts: WorkflowArtifactsService) {}

  @Get('runs/:runId')
  @ApiOperation({ summary: '列出指定工作流运行在 Workflow 产物库中的归档文件' })
  listRunArtifacts(
    @Param('runId') runId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.artifacts.listArtifactsForRun(runId, req.workbenchUser);
  }

  @Get(':ref/download')
  @ApiOperation({ summary: '下载 Workflow 产物库中的归档文件' })
  async downloadArtifact(
    @Param('ref') ref: string,
    @Req() req: WorkbenchAuthenticatedRequest,
    @Res() res: ExpressResponse,
  ) {
    const file = await this.artifacts.openAuthenticatedDownload(
      ref,
      req.workbenchUser,
    );
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    );
    res.setHeader('Content-Length', String(file.sizeBytes));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    file.stream.pipe(res);
  }
}
