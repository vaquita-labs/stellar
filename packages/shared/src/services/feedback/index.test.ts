import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  attachmentFindFirst: vi.fn(),
  attachmentFindMany: vi.fn(),
  postFindMany: vi.fn(),
  voteFindMany: vi.fn(async () => []),
}));

vi.mock('@vaquita/db', () => ({
  prisma: {
    feedbackAttachment: { findFirst: db.attachmentFindFirst, findMany: db.attachmentFindMany },
    feedbackPost: { findMany: db.postFindMany },
    feedbackVote: { findMany: db.voteFindMany },
  },
}));

const { getFeedbackAttachment, listFeedbackBoard } = await import('./index');

const post = (id: string, profileId: number) => ({
  id,
  kind: 'bug',
  title: 't',
  details: '',
  status: 'open',
  voteCount: 0,
  createdAt: new Date(),
  profileId,
  profile: { nickname: 'n' },
});

beforeEach(() => {
  vi.clearAllMocks();
  db.attachmentFindMany.mockImplementation(async ({ where }: { where: { postId: { in: string[] } } }) =>
    where.postId.in.map((postId) => ({ id: `att-${postId}`, postId })),
  );
});

describe('getFeedbackAttachment', () => {
  it('filters by the author wallet', async () => {
    db.attachmentFindFirst.mockResolvedValue(null);
    expect(await getFeedbackAttachment('a1', 'GOTHER')).toBeNull();
    expect(db.attachmentFindFirst.mock.calls[0]![0].where.post.walletAddress).toBe('GOTHER');
  });
});

describe('listFeedbackBoard attachments', () => {
  it('only carries attachment ids for the viewer own posts', async () => {
    db.postFindMany.mockResolvedValue([post('mine', 1), post('theirs', 2)]);
    const entries = await listFeedbackBoard({ viewerProfileId: 1 });
    expect(entries.find((e) => e.id === 'mine')!.attachmentIds).toEqual(['att-mine']);
    expect(entries.find((e) => e.id === 'theirs')!.attachmentIds).toEqual([]);
    expect(db.attachmentFindMany.mock.calls[0]![0].where.postId.in).toEqual(['mine']);
  });

  it('carries none when the viewer has no profile', async () => {
    db.postFindMany.mockResolvedValue([post('theirs', 2)]);
    const entries = await listFeedbackBoard({ viewerProfileId: null });
    expect(entries[0]!.attachmentIds).toEqual([]);
  });
});
