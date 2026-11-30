/* 探针输出的两个判据（release-check 与单测共用）。
 *
 * 背景（2026-11-29 验收测试工程师评审）：
 *   1. 探针「跳过」时以前 exit 0，门禁当绿的 —— 跳过不许当通过；
 *   2. 只凭 exit 0 也不算证据，必须打印出**可核对的通过计数**。
 */

/** 探针输出里的跳过关卡（没有就返回 null）。 */
export function probeSkipReason(output) {
  const match = String(output ?? '').match(/^(跳过|skip)[：: ].*$/m)
  return match === null ? null : match[0].trim()
}

/**
 * 探针输出里有没有可核对的通过计数。
 * 各家探针的尾巴并不统一（2026-11-30 逐个看源码确认过）：
 *   「全部通过（N 项）」「N/M 通过」「用例库探针通过（N 项）」
 *   「空数据巡检通过：N 项」「无障碍巡检通过：…」以及 smoke 直接打的 JSON `"ok": true`。
 */
export function probeHasCount(output) {
  return /通过（\s*\d+\s*项）|全部通过|巡检通过|\d+\s*\/\s*\d+\s*通过|"ok":\s*true/.test(String(output ?? ''))
}
