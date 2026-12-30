import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WorkbenchModule } from '../integrations/workbench/workbench.module.js';
import {
  ARTIFACT_STORAGE_PORT,
  ArtifactStorageFactory,
} from './artifact-storage.js';
import {
  OpenArtifactsController,
  PublicArtifactsController,
  WorkflowArtifactsController,
} from './workflow-artifacts.controller.js';
import { WorkflowArtifactsService } from './workflow-artifacts.service.js';

@Module({
  imports: [WorkbenchModule],
  controllers: [
    OpenArtifactsController,
    PublicArtifactsController,
    WorkflowArtifactsController,
  ],
  providers: [
    ArtifactStorageFactory,
    {
      provide: ARTIFACT_STORAGE_PORT,
      inject: [ConfigService, ArtifactStorageFactory],
      useFactory: (config: ConfigService, factory: ArtifactStorageFactory) =>
        factory.create(config),
    },
    WorkflowArtifactsService,
  ],
  exports: [ARTIFACT_STORAGE_PORT, WorkflowArtifactsService],
})
export class ArtifactsModule {}
