// v1.4 winners announcement. Type-only (the mobile app imports these with `import type`).

/** One announced winner as a Smart Buy member sees it. Other people's winners are masked; the award amount and credit state are only sent to the winner. */
export interface WinnerAnnouncementDto {
  id: string
  scheme_id: string
  scheme_name: string
  cycle_no: number
  /** "K. Ra... - Member #12", or "You - Member #12" for the winner. */
  winner_label: string
  is_me: boolean
  announced_at: string | null
  /** Only for the winner: the award, and whether an admin already approved it into the wallet. */
  award_amount: number | null
  credited: boolean
  /** vc16: the announcement video (an http(s) link the POS admin added), shown to every customer of the scheme; null when none. */
  video_url?: string | null
}
export interface MyWinnersResponse {
  items: WinnerAnnouncementDto[]
}

export type WinnerRowStatus = 'pending' | 'announced' | 'credited'
/** POS admin list: every draw winner, announced or not. */
export interface AdminWinnerRow {
  draw_id: string
  scheme_id: string
  scheme_name: string
  cycle_no: number
  draw_date: string | null
  member_id: string
  member_no: number
  customer_id: string | null
  customer_name: string | null
  phone_masked: string | null
  /** The scheme's prize value, offered as the default award. */
  default_amount: number
  announcement_id: string | null
  award_amount: number | null
  status: WinnerRowStatus
  announced_at: string | null
  approved_at: string | null
  /** The winner already took the prize as a product (POS redemption): crediting the wallet too would pay twice. */
  redeemed: boolean
  has_app_account: boolean
  /** vc16: the video link given when the winner was announced. */
  video_url?: string | null
}
export interface AdminWinnersResponse {
  items: AdminWinnerRow[]
}
export interface AnnounceWinnerRequest { draw_id: string; member_id: string; award_amount?: number; note?: string; by?: string; video_url?: string }
export interface AnnounceWinnerResponse { announcement_id: string; already: boolean; notified: number }
export interface ApproveWinnerRequest { by?: string }
export interface ApproveWinnerResponse { announcement_id: string; already: boolean; credited_amount: number; wallet_balance: number }
