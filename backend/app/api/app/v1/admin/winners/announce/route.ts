import { adminRoute } from '@/lib/sms/adminRoute'
import { only, reqNum, reqStr } from '@/lib/app/http'
import { announceWinner, MAX_AWARD } from '@/lib/app/winnersLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS desktop: announce one winner. Notifies the scheme's members; the winner also sees it on their dashboard. Safe to repeat.
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['draw_id', 'member_id', 'award_amount', 'note', 'by', 'video_url'])
  return announceWinner(company, {
    drawId: reqStr(b.draw_id, 'draw_id', 1, 36), memberId: reqStr(b.member_id, 'member_id', 1, 36),
    amount: b.award_amount === undefined || b.award_amount === null || b.award_amount === '' ? null : reqNum(b.award_amount, 'award_amount', 0, MAX_AWARD),
    note: b.note ? reqStr(b.note, 'note', 1, 300) : null, by: b.by ? reqStr(b.by, 'by', 1, 100) : null, videoUrl: b.video_url ? reqStr(b.video_url, 'video_url', 1, 500) : null,
  })
})
