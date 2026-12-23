import { Test, TestingModule } from '@nestjs/testing';
import {
  CommonModule,
} from './common/common.module.js';
import { HealthController } from './common/http/health.controller.js';

describe('HealthController', () => {
  let controller: HealthController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [CommonModule],
    }).compile();

    controller = module.get<HealthController>(HealthController);
  });

  it('returns service health', () => {
    expect(controller.getHealth()).toEqual({
      status: 'ok',
      service: 'workbench-workflow-backend',
    });
  });
});
