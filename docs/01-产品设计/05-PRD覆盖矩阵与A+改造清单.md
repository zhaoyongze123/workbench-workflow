# 05 PRD 覆盖矩阵与 A+ 改造清单

| 文档属性 | 内容 |
|---|---|
| 文档版本 | v1.0 |
| 日期 | 2026-12-24 |
| 上游依据 | 《04-产品需求规格.md》v1.0、《02-产品概念模型.md》v1.0 |
| 文档职责 | 按需求编号记录当前实现覆盖状态，明确 A 线编辑器体验补完范围，避免把“组件迁移”误判为“产品达标” |

## 1. 状态图例

| 标记 | 含义 |
|---|---|
| 已验证 | 有真实实现，且通过真实环境或自动化验证 |
| 部分 | 已有基础实现，但缺关键交互、规则或验证 |
| 仅表单 | 只有前端配置界面，发布/执行链路未支持 |
| 未开始 | 尚无实现 |
| 平台依赖 | 需要 Workbench 平台开放能力，当前待核验 |

## 2. PRD 覆盖矩阵

### 2.1 流程中心（WF / ED / ND / DT）

| 需求编号 | 状态 | 当前实现 | 主要缺口 |
|---|---|---|---|
| WF-01 创建独立工作流 | 已验证 | `/workflows` 列表新建草稿 | 无真实用户归属字段 |
| WF-02 工作流列表 | 部分 | 名称、草稿 revision、发布版本 | 无描述、启停、归档字段 |
| WF-03 搜索筛选 | 未开始 | — | 名称/状态筛选 |
| WF-04 编辑 | 已验证 | 名称、画布、业务配置草稿保存 | 无描述字段 |
| WF-05 复制 | 未开始 | — | 定义复制为独立工作流 |
| WF-06 启用 | 未开始 | — | 发布不等于启用 |
| WF-07 停用 | 未开始 | — | 阻止新正式运行 |
| WF-08 归档 | 未开始 | 仅有物理删除接口（用于测试数据治理） | 归档与历史保留 |
| WF-09 版本管理入口 | 部分 | 只展示当前发布版本与定义 | 历史版本列表、回滚 |
| ED-01 节点管理 | 已验证 | 添加、选择、移动、删除、多选、复制/粘贴/副本 | 画布右键菜单未实现 |
| ED-02 连线管理 | 已验证 | 创建/删除连线、删除节点自动重连 | 非法连接规则需随控制节点补全 |
| ED-03 画布视图控制 | 已验证 | 缩放、平移、适应画布、MiniMap、定位节点、自动布局 | — |
| ED-04 编辑辅助 | 已验证 | 撤销、重做、多选、复制粘贴、快捷键（⌘S/Z/Y/C/V/D/A、Delete、Esc） | — |
| ED-05 节点属性配置 | 已验证 | 九类节点属性面板 | 控制节点表单已具备，执行属开发线 B |
| ED-06 草稿保存 | 已验证 | 保存、dirty 状态、刷新恢复 | — |
| ED-07 校验反馈 | 已验证 | 发布前校验接口 + 问题面板（阻断/风险、点击定位节点）；控制节点配置与拓扑编译校验 | 发布时引擎外部依赖错误仍需人工排查 |
| ED-08 调试入口 | 已验证 | 草稿全流程测试、单节点测试入口；RunDialog/面板显示测试标记与副作用提示 | 单节点目前支持线性可编译节点，控制节点待 B |
| ND-01 Start | 部分 | 统一输入 Schema 配置 | 触发器入口；SchemaBuilder 必填/默认值补完中 |
| ND-02 Agent | 部分 | 引用编码、指令、输入映射、输出约定、执行策略 | 真实 Agent 选择器（开发线 C）；会话策略表单 |
| ND-03 Condition | 已验证 | 可视化规则编辑；分支端口 sourceHandle 映射；编译为 SWITCH javascript（decisionCases/defaultCase）；真实执行验证通过 | 分支表达式基于 Conductor JS 上下文，复杂表达式错误需在运行/校验时排查 |
| ND-04 Parallel | 已验证 | 多条分支出边编译为 FORK_JOIN，分支任务真实并行执行并汇聚 | 分支内嵌套复杂控制结构可用但 UI 未做专门约束提示 |
| ND-05 Join | 部分 | 编译为原生 JOIN（joinOn/joinMode），真实并行汇聚验证通过 | Conductor 原生仅等待全部分支；waitFor=any 当前显式校验拒绝，待后续方案 |
| ND-06 Loop | 部分 | 循环体 parentId 作用域 + body/next 端口；条件/集合模式编译为 DO_WHILE（maxIterations 边界、loopItem/loopIndex），真实执行验证通过；轮次状态回显归一化 | Loop 自定义 outputSchema 字段尚不能由原生 DO_WHILE 自动产出，待聚合映射阶段 |
| ND-07 Supervisor | 已验证 | 编译为 workbench_supervisor SIMPLE 任务；Worker 按 allowedAgents/maxSteps 受控调用真实 Agent 并校验输出约定，真实执行验证通过 | 当前为确定性轮询调度，自主规划型调度待后续增强 |
| ND-08 Human | 已验证 | 编译为 HUMAN 任务；新增人工任务提交接口与运行记录处理弹窗；真实并行/循环中挂起推进验证通过 | 人工待办中心/指派通知待执行中心阶段 |
| ND-09 End | 已验证 | 输出映射、编译为 outputParameters | 文件产物输出（DT-06） |
| DT-01 流程输入 | 部分 | SchemaBuilder 输入定义；后端校验必填/类型 | 本次补中文化、必填、默认值；约束细化 |
| DT-02 输入映射 | 部分 | 模板变量与本次变量选择器 | 文件/产物引用；类型兼容检查 |
| DT-03 节点输出约定 | 已验证 | 输出 Schema + Worker 输出校验 | 文件类型语义 |
| DT-04 运行级共享数据 | 部分 | Conductor 输出按路径引用；可见性按控制结构分析 | 显式共享变量模型 |
| DT-05 集合与循环数据 | 部分 | contracts 暴露 loopItem/loopIndex 可见性 | 编译与执行（开发线 B） |
| DT-06 文件与产物 | 未开始 | — | 平台文件引用与传递 |
| DT-07 流程输出 | 部分 | End outputs 编译输出；运行结果展示 | 产物输出、类型失败阻断 |
| DT-08 跨次状态 | 未开始 | — | 显式跨 Run 共享 |

### 2.2 自动化、校验与交付（TR / VA / TEST / VER / SH / CAP）

| 需求编号 | 状态 | 当前实现 | 主要缺口 |
|---|---|---|---|
| TR-01 触发器管理 | 未开始 | — | 多触发器、独立启停 |
| TR-02 手动触发 | 已验证 | 运行对话框 + 真实 Conductor 启动 | 并发策略、触发记录 |
| TR-03 定时触发 | 未开始 | — | 定时规则、时区、输入映射 |
| TR-04 事件触发 | 平台依赖 | — | Workbench Event Center 探测与订阅 |
| TR-05 外部调用触发 | 平台依赖 | — | 能力开放后调用 |
| TR-06 输入映射 | 未开始 | — | 触发器级映射与兼容检查 |
| TR-07 触发记录 | 未开始 | — | 来源、受理与未受理原因 |
| TR-08 导入触发配置 | 未开始 | — | 导入重新绑定并默认停用 |
| VA-01 拓扑校验 | 部分 | 编译器校验线性 Start→Agent*→End | 分支/并行/循环拓扑规则（开发线 B） |
| VA-02 节点配置校验 | 部分 | 发布时校验 Agent 引用/指令必填 | 前端即时校验与问题定位 |
| VA-03 控制流校验 | 部分 | 编译器显式拒绝未支持控制节点 | 控制规则校验（开发线 B） |
| VA-04 数据流校验 | 部分 | contracts 可见性单测 + 编译器引用校验 | 类型兼容与运行时校验 |
| VA-05 外部资源校验 | 部分 | 发布时校验 agentCode 非空 | 真实 Agent 可用性与授权（开发线 C） |
| VA-06 版本兼容 | 未开始 | — | 触发器与开放能力兼容检查 |
| VA-07 错误定位 | 部分 | 后端错误信息/toast | 问题列表与点击定位节点 |
| TEST-01 单节点测试 | 部分 | 截取目标节点及上游依赖、自动补测试 End、独立测试快照与真实执行；支持 Agent/Human/Supervisor/End 与 Condition（所有分支汇入测试 End） | Parallel/Join/Loop 依赖完整分支/循环体结构，当前显式提示使用“测试整个草稿” |
| TEST-02 完整流程测试 | 已验证 | 使用当前编辑态草稿独立测试快照，注册 `ww_test_<id>` 独立测试定义，不改正式发布版本 | — |
| TEST-03 测试记录与追溯 | 部分 | 运行记录带“草稿测试/单节点测试”标记并展示测试版本 | 独立筛选与生产统计排除待执行中心阶段 |
| VER-01 保存草稿 | 已验证 | 草稿 revision 递增 | — |
| VER-02 正式发布 | 已验证 | 编译并发布到 Conductor，版本递增 | 发布前完整校验与兼容检查 |
| VER-03 历史版本 | 已验证 | 新增 workflow_versions 表保存发布快照，面板展示版本列表、任务数、发布时间与当前版本标记 | 更丰富的版本对比不属于当前范围 |
| VER-04 版本切换/回滚 | 已验证 | 回滚前重新校验历史快照并确认 Conductor 版本存在；仅切换当前发布指针，不修改草稿；发布版本号取历史最大值 +1 | — |
| VER-05 发布与运行分离 | 部分 | 运行固定 publishedVersion | 启用/能力开放/分享独立状态 |
| SH-01 分享 | 未开始 | — | 指定版本定义快照 |
| SH-02 导入 | 未开始 | — | 独立新工作流与未发布草稿 |
| SH-03 重新校验绑定 | 未开始 | — | 资源重绑定、触发默认停用 |
| SH-04 定义复用 | 未开始 | — | 统一快照模型 |
| CAP-01 能力配置 | 未开始 | — | 稳定能力标识与输入输出 |
| CAP-02 主动开放 | 未开始 | — | 授权调用方发现调用 |
| CAP-03 关闭能力 | 未开始 | — | — |
| CAP-04 异步调用 | 平台依赖 | — | 受理返回 Run、查询/通知 |
| CAP-05 版本兼容 | 未开始 | — | 能力兼容检查 |
| CAP-06 禁止嵌套 | 部分 | 编译器不支持 SUB_WORKFLOW/START_WORKFLOW | 调用链防递归校验 |

### 2.3 Agent 资源与执行中心（AG / EX / HT / OB / RC / DB）

| 需求编号 | 状态 | 当前实现 | 主要缺口 |
|---|---|---|---|
| AG-01～04 发现/列表/筛选/详情 | 未开始 | Agent 节点手填 agentCode | Workbench Agent 目录（开发线 C） |
| AG-05 可用性检查 | 未开始 | — | 发布/运行时有效授权校验 |
| AG-06 使用关系 | 未开始 | — | Agent 被哪些工作流引用 |
| AG-07 画布选择器 | 未开始 | 文本输入 agentCode | 真实资源选择器 |
| AG-08 失效资源处理 | 未开始 | — | 定位并重新绑定 |
| EX-01 Run 列表 | 部分 | 工作流内运行记录列表（最多 20 条） | 独立执行中心、分页筛选 |
| EX-02 搜索筛选 | 未开始 | — | 状态/类型/时间筛选 |
| EX-03 Run 详情 | 部分 | 任务列表、最终输出、Conductor ID | 输入快照、产物、触发来源 |
| EX-04 版本追溯 | 部分 | Run 展示版本号 | 固定定义快照溯源 |
| EX-05 触发来源 | 未开始 | — | 触发记录与授权身份 |
| EX-06 实时执行状态 | 部分 | 运行中轮询状态 + 画布节点徽标 | 实际执行拓扑、等待/暂停 |
| EX-07 历史回放 | 未开始 | — | 执行事件轨迹 |
| EX-08 节点执行详情 | 部分 | 任务输入输出与错误 | Node Run 级开始/结束/耗时 |
| EX-09 尝试与动态任务 | 部分 | Conductor task 展示 | Attempt 区分、循环/重试/Supervisor 动态任务 |
| HT-01～05 人工任务 | 仅表单 | Human 节点配置 | 创建指派、待办、处理回传、挂起恢复 |
| OB-01 执行事件日志 | 部分 | 运行状态/错误展示 | 执行事件流 |
| OB-02 节点输入输出 | 已验证 | 任务输入输出展示 | — |
| OB-03/04 产物 | 未开始 | — | 产物关联、查看与引用 |
| OB-05 最终结果 | 已验证 | 运行最终输出展示 | 输出约定不符阻断 |
| RC-01 并发控制 | 未开始 | — | 并行/排队/拒绝策略 |
| RC-02/03 暂停恢复 | 未开始 | — | — |
| RC-04/05 重试 | 部分 | TaskDef 支持 retryCount | 人工重试、副作用确认、Attempt 记录 |
| RC-06 取消 | 未开始 | 平台无 cancel API | Conductor 终止适配与 UI |
| RC-07 重新执行 | 未开始 | — | 新 Run 复用入口 |
| RC-08 失败策略 | 未开始 | — | 失败终止/挂起人工 |
| RC-09 启停关系 | 未开始 | — | 工作流启停模型 |
| RC-10 断点恢复 | 未开始 | — | 非终态恢复 |
| DB-01～08 Dashboard | 未开始 | shadcn-admin 示例页 | 真实工作流/执行统计与跳转 |

### 2.4 全局需求（GL）

| 需求编号 | 状态 | 说明 |
|---|---|---|
| GL-01 身份及授权 | 未开始 | 当前无真实用户体系，依赖 Workbench 身份 |
| GL-02 数据隔离 | 未开始 | 单用户本地库，尚无归属隔离 |
| GL-03 数据契约 | 已验证 | Zod 契约、输入/输出校验 |
| GL-04 版本一致性 | 部分 | 草稿/发布分离已验证；测试快照未实现 |
| GL-05 可靠触发 | 未开始 | 仅手动运行 |
| GL-06 恢复能力 | 部分 | 运行状态由 Conductor 持久化；恢复控制未实现 |
| GL-07 安全执行 | 部分 | 输出校验与真实失败展示；副作用确认策略未实现 |
| GL-08 可观测追溯 | 部分 | 运行任务与输出可查；事件/尝试/产物缺失 |
| GL-09 易用性 | 部分 | 本次补变量选择器与可视化条件，仍需校验/调试完善 |
| GL-10 错误与反馈 | 已验证 | 保存/发布/运行错误明确反馈 |
| GL-11 真实数据 | 已验证 | 真实 Conductor/Agent 执行，无 Mock |
| GL-12 一致性 | 部分 | 面板/运行记录统一术语；平台对象待补 |
| GL-13 敏感资料 | 部分 | 未提交密钥；分享/日志脱敏待补 |

## 3. A 线编辑器体验补完（A+）清单

### A+ 第一批：变量引用与可视化配置（本次落地）

| 编号 | 改造项 | 验收标准 |
|---|---|---|
| A+-01 | 统一变量选择器 | 每个模板字段提供可点击“插入变量”，按来源分组、显示类型/描述、支持搜索；点击插入当前字段；保留 `@` 快捷补全 |
| A+-02 | 修复补全弹层定位 | 右侧面板滚动后弹层仍紧贴输入框，不因 scrollY 偏移 |
| A+-03 | 可见变量列表可读化 | 不再展示原始 `${...}` 源码为主，改为中文标签 + 类型 + 描述 |
| A+-04 | 条件规则可视化 | 条件分支默认使用可视化规则行（变量/固定值、操作符、AND/OR、增删条件）；Monaco JSON 仅作为高级折叠模式 |
| A+-05 | SchemaBuilder 产品化 | 中文文案，支持必填开关与默认值配置，覆盖 Start 输入与节点输出约定 |
| A+-06 | 输入/输出映射接入变量选择 | Agent 输入映射、End 最终输出通过统一模板字段获得变量选择器 |

验收：在编辑器内构建条件循环或变量映射时，无需手写 `${...}`，无需默认面对 JSON。

### A+ 第二批：校验与编辑辅助（本次已完成）

| 编号 | 改造项 | 验收标准 | 状态 |
|---|---|---|---|
| A+-07 | 发布前校验问题面板 | 后端校验接口返回阻断/风险问题（可定位节点）；工具栏校验入口、发布前强制校验、发布失败自动打开问题面板、点击问题定位节点 | 已完成 |
| A+-08 | 节点复制粘贴与快捷键 | 工具栏复制按钮、属性面板复制节点；⌘C/⌘V/⌘D/⌘Z/⌘⇧Z/⌘A、Delete 弹确认、Esc 清空选择；输入框内不拦截原生快捷键 | 已完成 |
| A+-09 | 定位节点与自动布局 | 工具栏节点定位菜单；问题面板定位联动画布居中；自动布局按无环层级排布并适应画布 | 已完成 |
| A+-10 | 版本历史与回滚 | 发布快照入库；版本页签展示历史列表、当前标记；回滚前重新校验并确认引擎版本存在，不修改草稿 | 已完成 |
| A+-11 | 草稿测试标记与测试入口 | 工具栏“测试”支持整个草稿/仅选中节点；独立 `ww_test_<id>` 测试定义与测试快照，不改正式发布版本；运行记录显示测试标记；对话框提示真实副作用 | 已完成（Condition 单测与全草稿控制流测试已支持；Parallel/Join/Loop 须使用整个草稿测试） |

### A+ 第二批验证记录（2026-12-24）

| 验证项 | 结果 |
|---|---|
| 后端/前端构建 | 均通过 |
| 数据库迁移 `0001_a_plus_batch2` | 已应用；新增 workflow_versions、workflow_runs.kind/test_node_id；历史 v4 已回填 |
| E2E `pnpm --filter @workbench-workflow/frontend test:e2e` | 15/15 通过（含校验定位、复制粘贴与快捷键、自动布局与定位、版本发布/回滚、草稿测试真实执行） |
| 单节点测试真实 API 验证 | 临时工作流仅执行 `agent_a` 任务并 COMPLETED；运行记录 kind=test、testNodeId=agent_a；正式 publishedVersion 保持为空；版本历史为空 |
| 测试数据治理 | E2E 与验证后 `[E2E]`/`[VERIFY]` 工作流 0 条、测试运行 0 条；真实工作流 publishedVersion=4、draftRevision=16 未变化；临时测试工作流已删除并清理测试定义 |
| 契约/后端测试 | contracts 8/8、backend 1/1 通过 |
| 改动文件 ESLint | 0 error（仅存量 react-refresh 风格 warning） |

### A+ 第一批验证记录（2026-12-24）

| 验证项 | 结果 |
|---|---|
| 前端构建 `pnpm --filter @workbench-workflow/frontend build` | 通过 |
| E2E `pnpm --filter @workbench-workflow/frontend test:e2e` | 10/10 通过（真实后端 + Conductor） |
| 变量选择器 | Agent 指令字段点击变量按钮，搜索 `topic` 并插入后 badge 由 1 个变 2 个；可见变量面板展示中文标签且不含 `${` 源码 |
| 可视化条件规则 | 默认展示可视化规则，无 Monaco；添加第二条条件；高级 JSON 可展开/折叠 |
| SchemaBuilder | 开始节点展示“属性名 / 默认值 / 必填 / 添加字段”，必填状态与契约一致 |
| 测试数据治理 | E2E 后 `[E2E]` 残留 0，真实工作流未被改写 |

实现位置：
- 变量选择器：`apps/frontend/src/features/workflows/components/variable-picker.tsx`
- 模板字段接入：`template-badge-input.tsx`、`template-badge-textarea.tsx`（所有使用模板字段的配置表单自动获得“插入变量”按钮）
- 可视变量摘要：`visible-variables-hint.tsx`
- 条件规则：`apps/frontend/src/features/workflows/config/condition-branches-editor.tsx`
- 输入/输出 Schema：`apps/frontend/src/features/workflows/components/schema-builder.tsx`

## 3.1 开发线 B 验证记录（2026-12-24）

| 验证项 | 结果 |
|---|---|
| 编译器与契约单测 | contracts 11/11 通过（线性、Condition、Parallel/Join、Loop、Human/Supervisor、可见性） |
| Condition 真实执行 | 高分输入命中 SWITCH 分支并执行 Agent；默认输入仅执行 SWITCH 空分支完成；Condition 单节点测试 COMPLETED 且不改变 publishedVersion |
| Parallel + Human + Join 真实执行 | FORK_JOIN 并行启动真实 Agent 与 HUMAN 任务；通过提交接口完成人工任务后 JOIN 汇聚，全部任务 COMPLETED，最终输出包含 Agent 结果与人工 approved |
| Loop 真实执行 | 集合模式遍历 2 项真实执行 2 轮 Agent（任务名 `body_1__1/__2`）；条件模式 + maxIterations=2 + Human 循环体完成 2 轮并终止；轮次状态回显归一到原节点 |
| Supervisor 真实执行 | `workbench_supervisor` 任务按 allowedAgents/maxSteps 调用真实 Agent，输出字段通过 outputSchema 校验，`output.supervisor.steps=1` |
| 浏览器 E2E | 16 条既有/控制端口与人工任务 UI 用例通过；新增人工任务提交弹窗推进流程用例（17 条回归） |
| 数据清理 | `[E2E]`/`[VERIFY]` 工作流 0 条、测试运行 0 条；真实工作流 publishedVersion=4、draftRevision=16 未变化 |

### 已知原生边界（显式暴露，不伪造）
- Join `waitFor=any`：Conductor 3.34.12 的 JOIN 仅按 joinOn 等待全部分支，`joinMode` 只有 SYNC/ASYNC 且均等待全部；当前校验与编译显式拒绝 `any`。
- Loop / Join 的 `outputSchema`：原生 DO_WHILE/JOIN 输出为引擎结构（如轮次映射、分支聚合），不会自动产出任意声明的业务字段；下游引用需按引擎输出结构或后续增加聚合映射。
- Supervisor：当前为确定性受控调度（按 allowedAgents 顺序、maxSteps 上限、done 提前结束），不是自主规划型 Supervisor。

## 3.2 开发线一（产品闭环与前端 UX）验证记录（2026-12-24）

范围：不依赖 Workbench 平台 API 即可落地的产品闭环——执行中心全局运行与控制、人工任务中心、触发器与触发记录、能力开放与分享导入、Dashboard 真实统计、工作流运行设置；同时按《前端开发与 UX 设计规范》清理 shadcn-admin 示例界面并重构导航。

### 官方来源与复用清单（Official First / Reuse First）

- 规范与组件来源：项目内 `.trae/skills/shadcn`（rules：styling / composition / forms / icons）、`components.json`（new-york、slate、lucide、`@/components/ui` 别名）、官方 shadcn CLI 引入组件。
- 通过官方 CLI 新增到 `apps/frontend/src/components/ui`：`chart`（Recharts 封装）、`empty`、`field`、`input-group`、`native-select`、`toggle-group`、`toggle`；已有官方组件直接复用：`card`、`table`、`tabs`、`dialog`、`sheet`、`dropdown-menu`、`collapsible`、`alert`、`alert-dialog`、`badge`、`button`、`select`、`switch`、`separator`、`skeleton`、`spinner`、`sonner`、`sidebar`、`sidebar` 布局。
- 上游源码修改：仅将 CLI 生成文件中的 `cn` 导入由包名 `cn` 调整为项目 `@/lib/utils`（与项目其余组件一致），未改动组件行为与样式。`pnpm-lock.yaml` 恢复为项目原有 `recharts ^3.8.1` 锁定版本，未新增依赖。
- 应用/模块/页面级复用：直接沿用 shadcn-admin 的 `SidebarProvider + AppSidebar + Main` 应用壳、页面标题+主操作区布局、Card 完整结构（Header/Title/Description/Content）、Tabs 页签模块、Dialog 表单模块、DropdownMenu 行操作菜单模块、Sheet 侧滑详情模块。
- 页面复用：`features/dashboard` 使用官方 Chart + Card 组合；`executions / human-tasks / triggers / capabilities` 为业务适配页面，由官方组件组合而成，未手写通用 UI 原语。
- 自研代码及必要性（仅业务适配层）：
  - `features/operations/api.ts`、`lib/api-client.ts`：真实 API 调用与 `ApiError` 解析；
  - `features/operations/run-status.ts`：Conductor 状态/来源到中文标签与 Badge variant 的业务映射；
  - `features/operations/human-output-form.tsx`：按 Human 节点 `outputSchema` 生成真实表单（官方 Field/FieldGroup/Input/Switch/Textarea/FieldError 组合）；
  - `features/operations/confirm-dialog.tsx`：官方 AlertDialog 的业务确认组合；
  - 各页面自身只做数据加载、状态反馈与官方组件编排，不封装新的通用组件。

### 渐进式披露与交互收敛

| 位置 | 收敛方式 |
|---|---|
| Dashboard | 移除与侧边栏重复的底部快捷入口、指标卡重复跳转与「查看详情」假入口；保留指标卡、7 日图表、状态分布与最近运行 |
| 工作流列表 | 卡片不再常驻启停 Switch 与并发 Select；次要设置收敛到卡片右上角「运行设置」按钮打开的 Dialog，卡片用 Badge 展示状态 |
| 执行中心 | 主筛选仅保留工作流/状态，运行类型与触发来源折叠在「更多筛选」并可显示已启用数量；4 个字段不再常驻；运行详情由 Dialog 改为右侧 Sheet，概览/任务/事件用 Tabs，任务输入输出用 Collapsible |
| 触发器 | 行操作收敛为「触发一次」+「更多操作」菜单（启用/停用、编辑、删除）；创建/编辑弹窗的 JSON 高级配置默认折叠，按需展开；弹窗内容超长时可滚动 |
| 能力与分享 | 能力行与分享行的复制/升级/关闭、复制 Token/导入/撤销收敛到「更多操作」菜单；兼容性差异以 Badge + 列表显式展示 |
| 全局 | 破坏性操作统一使用 ConfirmDialog（AlertDialog）；所有 Loading/Empty/Error 使用官方 Skeleton/Empty/Alert；表单使用 FieldGroup + Field + data-invalid/aria-invalid；状态反馈使用 Button + Spinner + data-icon，无自定义 isPending |

### 验证记录（2026-12-24）

| 验证项 | 结果 |
|---|---|
| 构建 | contracts、backend、frontend 构建均通过；routeTree 已重新生成包含 executions/human-tasks/triggers/capabilities |
| 单测 | contracts 11/11、backend 1/1、frontend 14 文件 87/87 通过（`vite.config.ts` 限定 vitest 仅收集 `src/**`，避免把 Playwright e2e 当作浏览器单测） |
| 真实 API 验证（47 项断言） | 启停/并发拒绝与触发记录、cron/时区/静态输入/映射字段校验、定时与手动触发器 CRUD、Webhook 密钥 401 与输入映射、分享创建/查询/导入（默认停用、未发布不可正式运行）/撤销后拒绝导入、能力开放/发现/兼容/固定版本调用/关闭拒绝/重新开放/升级、全局运行筛选、人工任务接口、不存在运行控制 404。说明：① 分享概要接口按设计不返回 token，脚本中该项断言口径随后修正；② 旧后端进程未加载最新级联删除实现导致删除导入工作流 500，重启加载最新构建后 DELETE 返回 200、再查 404 |
| 既有 E2E（`workflow-editor.spec.ts`） | 16/17 通过；失败项为「草稿测试使用独立快照并在运行记录标记为测试」超时，根因是本次重启后端未携带原进程运行时环境变量：后端日志 `未配置 WORKBENCH_ORIGIN，无法调用 Workbench 平台 Agent`（本机验证原使用 `AGENT_PROVIDER=deepseek` + 平台/LLM 凭证）。属环境凭证缺失，非本次 UI/接口改动回归；带凭证重启后端后可复测 |
| 新增 E2E（`e2e/operations.spec.ts`） | 7/7 通过：侧边栏清理、Dashboard 真实统计且无重复入口、执行中心更多筛选与 Sheet 详情、人工任务切换、触发器创建校验/高级配置折叠/更多操作/触发一次与触发记录、能力与分享兼容性及菜单、工作流运行设置 Dialog 与并发策略保存 |
| 真实浏览器验证 | 6 个页面 × 视口/主题（桌面浅/深、平板浅、移动浅/深）共 30/30 通过：标题可见、无 console/page 错误、无页面级横向溢出、主题 class 正确；30 张截图位于 `/tmp/ux-evidence/`。期间发现并修复 Dashboard 移动端图表卡片溢出（Card 增加 `min-w-0`）与触发器/导入弹窗展开后按钮超出视口（增加 `max-h-[85vh] overflow-y-auto`） |
| Lint | 新增与改动文件 0 error；仓库存量 3 个 `react-hooks/set-state-in-effect` error 位于未改动的编辑器文件（template-autocomplete.tsx×2、routes/workflows/$workflowId.tsx） |
| 测试数据治理 | 验证与 E2E 结束后：工作流仅保留真实「最小闭环验证」，triggers/trigger_records/shares/capabilities 均为 0，runs 恢复为基线 5 条 |

### 已知边界（显式暴露，不伪造）

- 触发器定时调度为后端进程内 20 秒 tick（仅调用 Conductor 启动运行），非独立调度集群；`docs/00-工程规范` 约束下未引入第二套任务队列。
- 能力发现/调用当前未接 Workbench 平台身份鉴权，需平台身份 API 就绪后接入；外部调用固定已开放快照版本。
- 分享导入仅导入定义与触发器（默认停用），不携带运行历史与共享能力开放配置。
- 移动端执行中心列表使用官方 Table 容器内部横向滚动，页面整体无横向溢出。

## 4. 后续开发线验收顺序

1. **A+ 第一批**：本次完成并通过 E2E。
2. **A+ 第二批**：编辑器体验收口。
3. **开发线 B**：九种节点全量编译与真实执行，跑通 E2E-01/E2E-03。
4. **开发线 C**：Workbench Agent 发现/执行/身份会话/平台触发，替换本地 Agent 文本编码与 DeepSeek 适配器。
5. **开发线一（产品闭环与前端 UX）**：已完成（见 3.2）；剩余依赖平台 API 的身份鉴权与 Agent 实联归入开发线 C，最终按 E2E-01～12 与 INV-01～30 验收。
