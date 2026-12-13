/* p5 watchdog 的 HTTP 入口：看巡检账本、手动巡一次。
 *
 * 手动巡检与后台 tick 走同一把派单租约锁（claimDispatchLock）：抢不到就 409，
 * 不排队、不重试，也就不存在两轮巡检同时介入同一张卡。
 */
import { claimDispatchLock } from '../dispatcher.js'
import { rejectUnknownFields } from '../route-contract.js'
import { scanWatchdog } from '../watchdog-run.js'
import { sanitizeWatchdog, sanitizeWatchdogLedger, WATCHDOG_LEDGER_KEY } from '../watchdog.js'

const INJECTED = ['getDispatcher', 'readJsonBody', 'sendJson']
let host = {
  getDispatcher: () => undefined,
  readJsonBody: () => {},
  sendJson: () => {},
}

/** 宿主能力由 configureWatchdogRoutes() 注入。 */
export function configureWatchdogRoutes(services) {
  host = { ...host, ...(services ?? {}) }
}

export async function handleWatchdogRoute({ method, route, req, res, store }) {
  if (method === 'GET' && route === '/watchdog/ledger') {
    const ledger = sanitizeWatchdogLedger(await store.readSide(WATCHDOG_LEDGER_KEY).catch(() => null))
    host.sendJson(res, 200, { ok: true, ledger, config: sanitizeWatchdog(store.snapshot().config?.watchdog) })
    return true
  }
  if (method === 'POST' && route === '/watchdog/scan') {
    const body = await host.readJsonBody(req)
    rejectUnknownFields('/watchdog/scan', body ?? {})
    const forced = body?.force !== false
    // 手动巡检与 tick 共用一把锁：抢不到就 409，不排队不重试。
    if (claimDispatchLock(store) !== true) {
      host.sendJson(res, 409, { ok: false, error: '派单租约被别人持有，这一轮不巡检（不排队、不重试）' })
      return true
    }
    const dispatcher = host.getDispatcher()
    const result = await scanWatchdog(store, {
      force: forced,
      isLive: sessionId => {
        if (dispatcher === undefined) return false
        try {
          return dispatcher.hasLiveSession(sessionId) === true
        } catch {
          return false
        }
      },
    })
    host.sendJson(res, 200, { ok: true, ...result })
    return true
  }
  return false
}
