// 固定的离线召回用例：验证定位机制，不代表真实模型回答质量。
export const retrievalCases = [
  { name: '中文局部问题', title: '前端资料', text: '# 组件\n组件负责界面。\n# 状态\n状态提升到公共父组件。', query: '状态提升', expected: '公共父组件' },
  { name: '英文大小写', title: 'React', text: '# 生命周期\n组件创建。\n# 共享信息\nContext Provider 共享信息。', query: 'CONTEXT', expected: 'Provider' },
  { name: '混合中英文', title: '通信', text: '# 本地\n普通变量。\n# 通信\n通过 props 和回调通知父组件。', query: 'props 回调', expected: '父组件' },
  { name: '函数标识符', title: 'Hook', text: '# 查询\nuseEffect 处理副作用。\n# 缓存\nuseMemo 保存计算结果。', query: 'useMemo', expected: '计算结果' },
  { name: '数字版本', title: '协议', text: '# 协议版本\nversion 2026 表示协议版本。\n# 描述\n其他说明。', query: '2026', expected: '协议版本' },
  { name: '标题不能替代正文命中', title: '性能优化', text: '# 介绍\n普通业务介绍。\n# 实践\n性能优化采用虚拟列表。', query: '性能优化', expected: '虚拟列表' },
  { name: '章节标题定位后文', title: '教程', text: '# 更新机制\n' + '填充说明。'.repeat(250) + '\n目标位置：使用统一的订阅处理。', query: '更新机制', expected: '更新机制' },
  { name: '原文没有答案', title: 'React', text: '# 状态\n只讨论状态。', query: '火山喷发', expected: null },
  { name: '文件标题不制造伪命中', title: '火山喷发', text: '只讨论组件状态，不涉及其他话题。', query: '火山喷发', expected: null },
  { name: '代码中的标识符', title: '实现', text: '# 输入\n```ts\nconst AbortController = controllerFactory();\n```\n# 输出\n输出说明。', query: 'AbortController', expected: 'controllerFactory' },
  { name: '中文双字召回', title: '性能', text: '# 技巧\n虚拟列表减少渲染节点。', query: '如何减少渲染', expected: '减少渲染节点' },
  { name: '标点查询不伪命中', title: '说明', text: '正常正文内容。', query: '!!!', expected: null },
] as const;
