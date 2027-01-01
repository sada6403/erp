import { awardLineKey } from '../src/features/smartbuy/WinnersCard';

describe('winner card: the winner\'s own award line', () => {
  it('says nothing for other members or a zero award', () => {
    expect(awardLineKey({ is_me: false, award_amount: null, credited: false })).toBeNull();
    expect(awardLineKey({ is_me: true, award_amount: 0, credited: false })).toBeNull();
  });
  it('waiting for approval, then credited', () => {
    expect(awardLineKey({ is_me: true, award_amount: 750.5, credited: false })).toBe('winners.awardPending');
    expect(awardLineKey({ is_me: true, award_amount: 750.5, credited: true })).toBe('winners.awardCredited');
  });
});

import { safeVideoUrl } from '../src/features/smartbuy/WinnersCard';
describe('winner card: the video link', () => {
  it('opens only http(s) links', () => {
    expect(safeVideoUrl('https://videos.example.com/draw2')).toBe('https://videos.example.com/draw2');
    expect(safeVideoUrl('javascript:alert(1)')).toBeNull();
    expect(safeVideoUrl('intent://x')).toBeNull();
    expect(safeVideoUrl(null)).toBeNull();
    expect(safeVideoUrl('https://a b')).toBeNull();
  });
});

import { nextWin } from '../src/features/smartbuy/WinWatcher';
describe('congratulations popup: once per win', () => {
  const w = (id: string, is_me: boolean) => ({ id, scheme_id: 's', scheme_name: 'Gold', cycle_no: 1, winner_label: 'x', is_me, announced_at: null, award_amount: 1000, credited: false }) as never;
  it('picks my newest unseen win and never an already shown or someone else\'s', () => {
    expect(nextWin([w('a', false), w('b', true), w('c', true)], [])).toMatchObject({ id: 'b' });
    expect(nextWin([w('b', true), w('c', true)], ['b'])).toMatchObject({ id: 'c' });
    expect(nextWin([w('b', true)], ['b'])).toBeNull();
    expect(nextWin([w('a', false)], [])).toBeNull();
    expect(nextWin(undefined, [])).toBeNull();
  });
});
