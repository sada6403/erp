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
