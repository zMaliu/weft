export const LIFECYCLE = {
  clarify: {
    label: '需求分析',
    output: '目标用户、使用场景与验收标准',
    prompt: '梳理现有需求和使用场景，找出待确认的问题，并建议可以验证的验收标准。',
  },
  framework: {
    label: '功能设计',
    output: '模块职责与技术选型',
    prompt: '根据需求检查模块划分、技术选型和职责边界，补齐缺失的功能设计。',
  },
  architecture: {
    label: '接口设计',
    output: '接口契约、目录与架构决策',
    prompt: '检查接口和架构能否覆盖已规划的场景，补齐缺失的契约与技术决策。',
  },
  progress: {
    label: '开发与验证',
    output: '任务、分工、阻塞与代码审核',
    prompt: '根据当前任务、分工、阻塞和审核记录，指出优先级最高的下一步，列出还需要验证的事项。',
  },
};
