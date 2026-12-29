import type { WorkflowBlueprint } from '@workbench-workflow/contracts';

export interface AxTemplateMeta {
  id: string;
  name: string;
  scenario: string;
  nodeKinds: string[];
}

export const AX_TEMPLATE_INDEX: AxTemplateMeta[] = [
  {
    id: 'linear-report',
    name: '自动采集与汇总报告',
    scenario: '无复杂分支，Agent 采集资料后交由下游整理输出',
    nodeKinds: ['start', 'agent', 'end'],
  },
  {
    id: 'loop-verify-approval',
    name: '采集核验循环 + 发起审批',
    scenario: '循环采集与质检，不通过则带反馈整改，通过后自动发起 OA 审批',
    nodeKinds: ['start', 'loop', 'agent', 'end'],
  },
  {
    id: 'condition-triage',
    name: '智能分诊与条件路由',
    scenario: '先由 Agent 识别类型或金额等级，再按条件走不同处理分支',
    nodeKinds: ['start', 'agent', 'condition', 'end'],
  },
  {
    id: 'parallel-analysis',
    name: '并行多维分析与汇总',
    scenario: '多个 Agent 同时并行调研不同维度，经 Join 汇聚后生成终稿',
    nodeKinds: ['start', 'parallel', 'agent', 'join', 'end'],
  },
];

const AX_TEMPLATES: Record<string, WorkflowBlueprint> = {
  'linear-report': {
    name: '自动采集与汇总报告',
    start: {
      inputSchema: [
        { name: 'topic', label: '分析主题', type: 'string', required: true },
      ],
      businessIdentifierField: 'topic',
    },
    nodes: [
      {
        id: 'collect',
        kind: 'agent',
        label: '资料采集',
        agentCode: '<替换为真实agentCode>',
        instruction:
          '请围绕「${workflow.input.topic}」从相关业务系统梳理核心事实与关键指标，形成结构化素材。',
        inheritUpstream: false,
        outputSchema: [
          { name: 'summary', label: '核心事实摘要', type: 'string', required: true },
          { name: 'sourceCount', label: '有效来源条数', type: 'number', required: true },
        ],
      },
      {
        id: 'write_report',
        kind: 'agent',
        label: '报告撰写',
        agentCode: '<替换为真实agentCode>',
        instruction:
          '基于以下采集摘要撰写面向管理层的结论报告：\n\n- 主题：${workflow.input.topic}\n- 素材（共 ${collect.output.sourceCount} 条）：${collect.output.summary}',
        inheritUpstream: false,
        outputSchema: [
          { name: 'report', label: '最终报告', type: 'string', required: true },
        ],
      },
    ],
    end: {
      outputs: [
        { name: 'report', label: '最终报告', value: '${write_report.output.report}' },
      ],
    },
  },
  'loop-verify-approval': {
    name: '采集核验循环与审批',
    nodes: [
      {
        id: 'verify_loop',
        kind: 'loop',
        label: '采集与核验循环',
        mode: 'condition',
        maxIterations: 3,
        onMaxIterationsExceeded: 'fail',
        variables: [
          {
            name: 'feedback',
            label: '核验整改意见',
            type: 'string',
            initialValue: '',
            updateValue: '${verify.output.feedback}',
          },
          {
            name: 'lastDraft',
            label: '上一轮摘要',
            type: 'string',
            initialValue: '',
            updateValue: '${collect.output.summary}',
          },
        ],
        exitCondition: {
          combinator: 'all',
          conditions: [
            {
              left: { kind: 'nodeOutput', nodeId: 'verify', path: ['passed'] },
              operator: 'eq',
              right: { kind: 'literal', value: true },
            },
          ],
        },
        outputMappings: [
          { name: 'verifiedSummary', label: '核验确认摘要', value: '${verify.output.verifiedSummary}' },
        ],
        body: {
          nodes: [
            {
              id: 'collect',
              kind: 'agent',
              label: '业务数据采集',
              agentCode: '<替换为采集agentCode>',
              instruction:
                '请从业务系统整理近期核心数据，形成摘要。\n\n如果存在上一轮摘要（${verify_loop.vars.lastDraft}）或核验修改意见（${verify_loop.vars.feedback}），请围绕意见补充真实事实。',
              inheritUpstream: false,
              outputSchema: [
                { name: 'summary', label: '数据摘要', type: 'string', required: true },
              ],
            },
            {
              id: 'verify',
              kind: 'agent',
              label: '完整性核验',
              agentCode: '<替换为核验agentCode>',
              instruction:
                '请核验以下汇总是否包含充分的真实业务事实且可直接提交审批：\n\n${collect.output.summary}',
              inheritUpstream: false,
              outputSchema: [
                { name: 'passed', label: '是否通过', type: 'boolean', required: true },
                { name: 'feedback', label: '整改意见', type: 'string', required: true },
                { name: 'verifiedSummary', label: '核验摘要', type: 'string', required: true },
              ],
            },
          ],
        },
      },
      {
        id: 'submit_oa',
        kind: 'agent',
        label: '发起 OA 审批',
        agentCode: '<替换为审批agentCode>',
        instruction:
          '请在 OA 中选择合适的审批模板提交以下已核验材料：\n\n${verify_loop.output.verifiedSummary}',
        inheritUpstream: false,
        outputSchema: [
          { name: 'approvalId', label: '审批单号', type: 'string', required: true },
        ],
      },
    ],
    end: {
      outputs: [
        { name: 'approvalId', label: '审批单号', value: '${submit_oa.output.approvalId}' },
      ],
    },
  },
  'condition-triage': {
    name: '智能分诊与条件路由',
    start: {
      inputSchema: [
        { name: 'requestText', label: '工单内容', type: 'string', required: true },
      ],
    },
    nodes: [
      {
        id: 'classify',
        kind: 'agent',
        label: '意图分级',
        agentCode: '<替换为分类agentCode>',
        instruction: '请判断以下工单的紧急等级（urgent / normal）：${workflow.input.requestText}',
        inheritUpstream: false,
        outputSchema: [
          { name: 'level', label: '等级', type: 'string', required: true },
        ],
      },
      {
        id: 'route',
        kind: 'condition',
        label: '等级分流',
        defaultBranchId: 'normal_branch',
        branches: [
          {
            id: 'urgent_branch',
            label: '加急处理',
            rule: {
              combinator: 'all',
              conditions: [
                {
                  left: { kind: 'nodeOutput', nodeId: 'classify', path: ['level'] },
                  operator: 'eq',
                  right: { kind: 'literal', value: 'urgent' },
                },
              ],
            },
            outputMappings: [
              { name: 'result', value: '${urgent_agent.output.reply}' },
            ],
          },
          {
            id: 'normal_branch',
            label: '常规处理',
            rule: {
              combinator: 'all',
              conditions: [
                {
                  left: { kind: 'nodeOutput', nodeId: 'classify', path: ['level'] },
                  operator: 'neq',
                  right: { kind: 'literal', value: 'urgent' },
                },
              ],
            },
            outputMappings: [
              { name: 'result', value: '${normal_agent.output.reply}' },
            ],
          },
        ],
        outputSchema: [{ name: 'result', label: '处理结论', type: 'string', required: true }],
      },
      {
        id: 'urgent_agent',
        kind: 'agent',
        label: '加急响应',
        agentCode: '<替换为响应agentCode>',
        instruction: '请加急处理工单：${workflow.input.requestText}',
        inheritUpstream: false,
        outputSchema: [{ name: 'reply', type: 'string', required: true }],
      },
      {
        id: 'normal_agent',
        kind: 'agent',
        label: '常规响应',
        agentCode: '<替换为响应agentCode>',
        instruction: '请常规处理工单：${workflow.input.requestText}',
        inheritUpstream: false,
        outputSchema: [{ name: 'reply', type: 'string', required: true }],
      },
    ],
    edges: [
      { from: 'start', to: 'classify' },
      { from: 'classify', to: 'route' },
      { from: 'route', to: 'urgent_agent', handle: 'urgent_branch' },
      { from: 'route', to: 'normal_agent', handle: 'normal_branch' },
      { from: 'urgent_agent', to: 'end' },
      { from: 'normal_agent', to: 'end' },
    ],
    end: {
      outputs: [{ name: 'result', value: '${route.output.result}' }],
    },
  },
  'parallel-analysis': {
    name: '并行多维分析与汇总',
    start: {
      inputSchema: [
        { name: 'target', label: '分析对象', type: 'string', required: true },
      ],
    },
    nodes: [
      { id: 'fork', kind: 'parallel', label: '并行拆解' },
      {
        id: 'biz_agent',
        kind: 'agent',
        label: '业务面分析',
        agentCode: '<替换为业务agentCode>',
        instruction: '从业务增长视角分析：${workflow.input.target}',
        inheritUpstream: false,
        outputSchema: [{ name: 'note', type: 'string', required: true }],
      },
      {
        id: 'risk_agent',
        kind: 'agent',
        label: '风险面分析',
        agentCode: '<替换为风险agentCode>',
        instruction: '从合规与风险视角分析：${workflow.input.target}',
        inheritUpstream: false,
        outputSchema: [{ name: 'note', type: 'string', required: true }],
      },
      {
        id: 'join',
        kind: 'join',
        label: '汇聚结果',
        waitFor: 'all',
        outputMappings: [
          { name: 'bizNote', value: '${biz_agent.output.note}' },
          { name: 'riskNote', value: '${risk_agent.output.note}' },
        ],
        outputSchema: [
          { name: 'bizNote', type: 'string', required: true },
          { name: 'riskNote', type: 'string', required: true },
        ],
      },
      {
        id: 'summary',
        kind: 'agent',
        label: '综合研判',
        agentCode: '<替换为总结agentCode>',
        instruction:
          '请综合以下两路结论给出最终建议：\n- 业务：${join.output.bizNote}\n- 风险：${join.output.riskNote}',
        inheritUpstream: false,
        outputSchema: [{ name: 'conclusion', type: 'string', required: true }],
      },
    ],
    edges: [
      { from: 'start', to: 'fork' },
      { from: 'fork', to: 'biz_agent' },
      { from: 'fork', to: 'risk_agent' },
      { from: 'biz_agent', to: 'join' },
      { from: 'risk_agent', to: 'join' },
      { from: 'join', to: 'summary' },
      { from: 'summary', to: 'end' },
    ],
    end: {
      outputs: [{ name: 'conclusion', value: '${summary.output.conclusion}' }],
    },
  },
};

export interface AxGuideContent {
  topic: string;
  title: string;
  content: string;
  blueprintExample?: WorkflowBlueprint;
  availableTopics: string[];
}

const AVAILABLE_TOPICS = [
  'overview',
  'nodes.agent',
  'nodes.loop',
  'nodes.condition',
  'nodes.parallel',
  'nodes.supervisor',
  'patch',
  'triggers',
  'templates',
  ...AX_TEMPLATE_INDEX.map((t) => `template:${t.id}`),
];

export function getAxGuide(topicInput?: string): AxGuideContent {
  const topic = (topicInput ?? 'overview').trim() || 'overview';

  if (topic.startsWith('template:')) {
    const id = topic.slice('template:'.length);
    const tpl = AX_TEMPLATES[id];
    const meta = AX_TEMPLATE_INDEX.find((t) => t.id === id);
    if (tpl && meta) {
      return {
        topic,
        title: `内置模板：${meta.name}`,
        content: `适用场景：${meta.scenario}。\n请将占位符 <替换为真实agentCode> 替换为 workflow.context.inspect 返回的真实 agentCode 后，直接传给 workflow.blueprint.save。`,
        blueprintExample: tpl,
        availableTopics: AVAILABLE_TOPICS,
      };
    }
  }

  switch (topic) {
    case 'nodes.agent':
      return {
        topic,
        title: 'Agent 节点 AI-Native 编写规范',
        content: [
          '1. 编写原则：instruction 用自然语言描述业务目标与验收标准，禁止硬编码平台内部 App ID 或具体 API 函数名。',
          '2. 变量引用：直接在 instruction 中内联 ${workflow.input.字段} 或 ${上游节点ID.output.字段}，同时建议设 inheritUpstream: false 以减少冗余上下文。',
          '3. 输出契约：仅在需要被下游节点、条件或循环引用时声明 outputSchema（含 name/label/type/required）。',
          '4. 会话策略：默认 session: "isolated"；仅循环内需要延续对话记忆时设为 "run"。',
        ].join('\n'),
        availableTopics: AVAILABLE_TOPICS,
      };

    case 'nodes.loop':
      return {
        topic,
        title: 'Loop 循环节点声明规范',
        content: [
          '1. 直接在 loop 节点内写 body: { nodes: [...] } 即可，服务端会自动设置 parentId、展开 body 入口边（handle="body"）、回边以及退出边（handle="next"）。',
          '2. variables 用于跨轮次状态传递（initialValue + updateValue），循环体内节点通过 ${loopId.vars.变量名} 引用。',
          '3. exitCondition 为结构化退出条件（如 left: { kind: "nodeOutput", nodeId: "verify", path: ["passed"] }, operator: "eq", right: { kind: "literal", value: true }）。',
          '4. outputMappings 把最终结果映射为循环节点输出，循环下游通过 ${loopId.output.字段名} 引用。',
        ].join('\n'),
        blueprintExample: AX_TEMPLATES['loop-verify-approval'],
        availableTopics: AVAILABLE_TOPICS,
      };

    case 'nodes.condition':
      return {
        topic,
        title: 'Condition 条件分支节点声明规范',
        content: [
          '1. 每个 branch 定义 id、label 与 rule，edges 中必须用 { from: "条件节点id", to: "分支首节点id", handle: "branch_id" } 显式连出。',
          '2. defaultBranchId 指向兜底分支 id；注意底层契约要求每个分支的 rule.conditions 至少包含 1 个条件（不要写空数组），兜底分支可写对立条件或 isNotEmpty 兜底。',
          '3. 若分支合流后下游需要统一读取结果，可在各 branch 配置 outputMappings 归一化映射到条件节点输出，下游用 ${条件节点id.output.字段名} 引用。',
        ].join('\n'),
        blueprintExample: AX_TEMPLATES['condition-triage'],
        availableTopics: AVAILABLE_TOPICS,
      };

    case 'nodes.parallel':
      return {
        topic,
        title: 'Parallel + Join 并行汇聚规范',
        content: [
          '1. parallel 节点通过多条出边分别连向并行分支首节点，再全部汇入同一个 join 节点。',
          '2. join 节点使用 waitFor: "all" | "any"，并通过 outputMappings 把各分支输出映射为统一字段，供汇总节点通过 ${joinId.output.字段名} 引用。',
        ].join('\n'),
        blueprintExample: AX_TEMPLATES['parallel-analysis'],
        availableTopics: AVAILABLE_TOPICS,
      };

    case 'nodes.supervisor':
      return {
        topic,
        title: 'Supervisor 受控调度节点规范',
        content: [
          '1. 适用场景：任务步骤数不固定，需要按 goal 由多个 allowedAgents 在 maxSteps（1~100）内自主协作完成。',
          '2. 必填字段：goal（自然语言总目标）、allowedAgents（真实 agentCode 数组）、maxSteps；可配 outputSchema。',
        ].join('\n'),
        availableTopics: AVAILABLE_TOPICS,
      };

    case 'patch':
      return {
        topic,
        title: 'Blueprint 局部增量修改（workflow.blueprint.patch）规范',
        content: [
          '1. 修改已有工作流时，优先使用 workflow.blueprint.patch 并传入 expectedDraftRevision，服务端默认保留原画布坐标（仅对新增节点就近排版，传 relayout: true 才全图重排）。',
          '2. 支持的操作（operations 数组）：',
          '   - { "op": "rename", "name": "新名称" }',
          '   - { "op": "set_start", "start": { "label": "新标题" } }  // 仅更新显式传入字段，不会清空原 inputSchema',
          '   - { "op": "set_end", "end": { "outputs": [...] } }',
          '   - { "op": "add_node", "node": { ... }, "afterNodeId": "上游id" }  // 也支持 beforeNodeId / connectFrom / connectTo',
          '   - { "op": "update_node", "nodeId": "目标id", "patch": { "instruction": "..." } }',
          '   - { "op": "remove_node", "nodeId": "目标id", "reconnectBridge": true }',
          '   - { "op": "connect", "from": "a", "to": "b", "handle": "分支id可选" }',
          '   - { "op": "disconnect", "from": "a", "to": "b" }',
          '   - { "op": "upsert_trigger", "trigger": { "name": "...", "type": "schedule", "enabled": false, "config": { ... } } }',
          '   - { "op": "remove_trigger", "name": "触发器名称" }',
          '3. 线上触发器安全边界：触发器属于实时配置，对已发布工作流修改已启用触发器会立即影响调度；若涉及线上触发器改动，需先向用户确认并传入 applyLiveTriggerChanges: true。',
        ].join('\n'),
        availableTopics: AVAILABLE_TOPICS,
      };

    case 'triggers':
      return {
        topic,
        title: '触发器与后台授权规范',
        content: [
          '1. 可在 blueprint.triggers 中声明 manual / schedule / webhook 触发器；新建触发器默认 enabled: false 保证安全。',
          '2. schedule 示例 config：{ "cronExpression": "0 9 * * 1-5", "zoneId": "Asia/Shanghai", "inputMapping": {}, "staticInput": {} }（注意时区字段为 zoneId）。',
          '3. webhook 示例 config：{ "secret": "whsec_example_123456", "inputMapping": {} }（若填写 secret 长度至少 8 位；查询蓝图时会脱敏返回 hasSecret，更新时未传新密钥自动保留原密钥）。',
          '4. 线上实时生效边界：触发器独立于草稿版本，修改或启停已发布工作流的线上触发器会立即影响调度；保存时默认阻断未确认的线上触发器改动，需先向用户确认后传入 applyLiveTriggerChanges: true。',
          '5. 提醒：定时或 Webhook 无人值守运行需要工作流所有者在界面点击一次「申请后台授权」完成 CAP-04 离线委托。',
        ].join('\n'),
        availableTopics: AVAILABLE_TOPICS,
      };

    case 'templates':
      return {
        topic,
        title: '内置场景模板目录',
        content: [
          '已内置以下 4 套常用蓝图模板，可调用 workflow.guide.get({ topic: "template:<id>" }) 获取完整 Blueprint：',
          ...AX_TEMPLATE_INDEX.map((t) => `- template:${t.id}（${t.name}）：${t.scenario}`),
        ].join('\n'),
        availableTopics: AVAILABLE_TOPICS,
      };

    case 'overview':
    default:
      return {
        topic: 'overview',
        title: 'Workbench Workflow AX 快速搭建指南',
        content: [
          '【黄金 3 步路径】',
          '1) 调用 workflow.context.inspect 获取当前用户已有工作流与可用 Agent 目录（支持 keyword / agentKeyword 过滤，禁止编造 agentCode）。',
          '2) 需要循环/条件/并行等复杂结构时，按需调用 workflow.guide.get(topic="nodes.loop" / "patch" / "templates")。',
          '3) 提交声明式 Blueprint 给 workflow.blueprint.save 或用 workflow.blueprint.patch 增量修改（自动保留原画布坐标）。',
          '4) 运营排查：用 workflow.run.list 查找历史运行，用 workflow.run.inspect(view="summary|failures|artifacts") 定位异常或交付产物，用 workflow.get(view="readiness|diff|test_scope") 检查上线就绪与差异。',
          '【安全边界】默认建好草稿并确认 diagnostics.canPublish=true 后汇报给用户（附 editorUrl），仅在用户明确要求“发布”时才调用 workflow.publish。',
        ].join('\n'),
        blueprintExample: AX_TEMPLATES['linear-report'],
        availableTopics: AVAILABLE_TOPICS,
      };
  }
}
