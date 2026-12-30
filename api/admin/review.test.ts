// @vitest-environment node
/**
 * admin/review.ts 테스트 — 상태 전환, 롤백 시나리오
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

beforeEach(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-auth';
  vi.clearAllMocks();
});

// adminAuth 모킹
vi.mock('../_lib/adminAuth.js', () => ({
  verifyAdminToken: vi.fn().mockReturnValue({ email: 'admin@test.com', role: 'admin' }),
}));

// rateLimit 모킹 — admin rateLimit 추가로 인한 pipeline mock 필요
vi.mock('../_lib/rateLimit.js', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ limited: false }),
}));

// redis.js 모킹
const mockKv = {
  get: vi.fn(),
  set: vi.fn().mockResolvedValue('OK'),
  sadd: vi.fn().mockResolvedValue(1),
  srem: vi.fn().mockResolvedValue(1),
};
vi.mock('../_lib/redis.js', () => ({ kv: mockKv }));

const { default: handler } = await import('./review.js');
const { verifyAdminToken } = await import('../_lib/adminAuth.js');

/** res 목 객체 팩토리 */
function makeRes() {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
  } as any;
}

/** req 목 객체 팩토리 */
function makeReq(body: any = {}) {
  return { method: 'POST', body, headers: { authorization: 'Bearer valid-admin-token' } };
}

describe('admin/review handler', () => {
  // 에러: POST 이외 메서드
  it('POST가 아닌 메서드는 405를 반환한다', async () => {
    const res = makeRes();
    await handler({ method: 'GET', body: {}, headers: {} }, res);
    expect(res.status).toHaveBeenCalledWith(405);
  });

  // 에러: 관리자 인증 실패
  it('관리자 인증 실패 시 401을 반환한다', async () => {
    (verifyAdminToken as any).mockReturnValueOnce(null);
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action: 'approve' }), res);
    expect(res.status).toHaveBeenCalledWith(401);
  });

  // 에러: 잘못된 액션
  it('잘못된 action은 400을 반환한다', async () => {
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action: 'delete' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  // 에러: 이메일 누락
  it('이메일 누락 시 400을 반환한다', async () => {
    const res = makeRes();
    await handler(makeReq({ action: 'approve' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  // 에러: 사용자 없음
  it('존재하지 않는 사용자는 404를 반환한다', async () => {
    mockKv.get.mockResolvedValue(null);
    const res = makeRes();
    await handler(makeReq({ email: 'noone@test.com', action: 'approve' }), res);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  // 정상: pending → approved
  it('pending 사용자를 approve하면 성공한다', async () => {
    mockKv.get.mockResolvedValue({ email: 'user@test.com', status: 'pending' });
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action: 'approve' }), res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    expect(mockKv.sadd).toHaveBeenCalledWith('users:approved', 'user@test.com');
    expect(mockKv.srem).toHaveBeenCalledWith('users:pending', 'user@test.com');
    // kv.set에 status: "approved"가 포함된 객체가 전달되어야 함
    const savedUser = mockKv.set.mock.calls[0][1] as any;
    expect(savedUser.status).toBe('approved');
    expect(savedUser.reviewedAt).toBeTruthy();
  });

  // 정상: pending → rejected
  it('pending 사용자를 reject하면 성공한다', async () => {
    mockKv.get.mockResolvedValue({ email: 'user@test.com', status: 'pending' });
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action: 'reject', note: '사유' }), res);
    expect(mockKv.sadd).toHaveBeenCalledWith('users:rejected', 'user@test.com');
    expect(mockKv.srem).toHaveBeenCalledWith('users:pending', 'user@test.com');
    const savedUser = mockKv.set.mock.calls[0][1] as any;
    expect(savedUser.reviewNote).toBe('사유');
  });

  // 에러: sadd 성공 후 srem 실패 → sadd 복원
  it('srem 실패 시 sadd를 복원하고 500을 반환한다', async () => {
    mockKv.get.mockResolvedValue({ email: 'user@test.com', status: 'pending' });
    mockKv.sadd.mockResolvedValueOnce(1);
    mockKv.srem.mockRejectedValueOnce(new Error('Redis error'));
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action: 'approve' }), res);
    expect(res.status).toHaveBeenCalledWith(500);
    // 복원 시도: srem('users:approved', ...) 호출
    expect(mockKv.srem).toHaveBeenCalledWith('users:approved', 'user@test.com');
  });

  // 에러: set 실패 → 집합 복원
  it('set 실패 시 집합을 복원하고 500을 반환한다', async () => {
    mockKv.get.mockResolvedValue({ email: 'user@test.com', status: 'pending' });
    mockKv.set.mockRejectedValueOnce(new Error('Redis error'));
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action: 'approve' }), res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  // 읽은 뒤 회원 탈퇴가 기록을 지운 경우 (그집얼마 세션571)
  it("기록이 그사이 지워졌으면 되살리지 않고 새 모음에서만 빼고 404를 반환한다", async () => {
    mockKv.get.mockResolvedValue({ email: 'user@test.com', status: 'pending' });
    mockKv.set.mockResolvedValueOnce(null);
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action: 'approve' }), res);
    expect(mockKv.set).toHaveBeenCalledWith('user:user@test.com', expect.anything(), { xx: true });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockKv.srem).toHaveBeenLastCalledWith('users:approved', 'user@test.com');
    // 옛 모음에 다시 넣으면 지운 회원의 이메일이 되살아난다
    expect(mockKv.sadd).not.toHaveBeenCalledWith('users:pending', 'user@test.com');
  });

  // 정상: approved → suspended (force-logout)
  it('approved 사용자를 force-logout하면 suspended로 전환한다', async () => {
    mockKv.get.mockResolvedValue({ email: 'user@test.com', status: 'approved' });
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action: 'force-logout' }), res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true, message: '강제 로그아웃 처리되었습니다' }));
    expect(mockKv.sadd).toHaveBeenCalledWith('users:suspended', 'user@test.com');
    expect(mockKv.srem).toHaveBeenCalledWith('users:approved', 'user@test.com');
    const savedUser = mockKv.set.mock.calls[0][1] as any;
    expect(savedUser.status).toBe('suspended');
    expect(savedUser.reviewNote).toBe('관리자 강제 로그아웃');
  });

  // 정상: force-logout에 사유 전달 시 사유가 우선
  it('force-logout에 note 전달 시 해당 사유가 저장된다', async () => {
    mockKv.get.mockResolvedValue({ email: 'user@test.com', status: 'approved' });
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action: 'force-logout', note: '악의적 사용' }), res);
    const savedUser = mockKv.set.mock.calls[0][1] as any;
    expect(savedUser.reviewNote).toBe('악의적 사용');
  });

  // 같은 상태로 전환 시 srem 안함
  it('같은 상태로 전환 시 srem을 호출하지 않는다', async () => {
    mockKv.get.mockResolvedValue({ email: 'user@test.com', status: 'approved' });
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action: 'approve' }), res);
    expect(mockKv.sadd).toHaveBeenCalledWith('users:approved', 'user@test.com');
    expect(mockKv.srem).not.toHaveBeenCalled();
  });
});

// 정지·거절한 회원의 카카오 역참조 (그집얼마 세션571) — 만료 동작은 auth/kakao-leave.test.ts 가 본다
describe('admin/review 카카오 역참조', () => {
  const linkCalls = (fn: any) => fn.mock.calls.filter(([key]: [string]) => key.startsWith('kakao:'));

  it.each(['reject', 'force-logout'])('%s: 역참조 쓰기가 실패해도 응답은 그대로이고 로그에 개인정보가 없다', async (action) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockKv.get.mockImplementation(async (key: string) =>
      key.startsWith('user:') ? { email: 'user@test.com', status: 'approved', kakaoId: '12345' } : null);
    mockKv.set.mockResolvedValueOnce('OK').mockRejectedValueOnce(new Error('down: ["set","kakao:12345","user@test.com"]'));
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action }), res);
    expect(linkCalls(mockKv.set)).toEqual([['kakao:12345', 'user@test.com']]);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls.flat().join(' ')).not.toMatch(/@test\.com|12345/);
    consoleError.mockRestore();
  });

  it('카카오번호가 없는 회원(비밀번호 가입)은 역참조를 읽지도 쓰지도 않는다', async () => {
    mockKv.get.mockResolvedValue({ email: 'user@test.com', status: 'approved' });
    await handler(makeReq({ email: 'user@test.com', action: 'reject' }), makeRes());
    expect(linkCalls(mockKv.get)).toEqual([]);
    expect(linkCalls(mockKv.set)).toEqual([]);
  });
});

describe('admin/review 배치 처리', () => {
  // 배치: 정상 처리 (2건)
  it('emails 배열로 여러 건을 일괄 처리한다', async () => {
    mockKv.get
      .mockResolvedValueOnce({ email: 'a@test.com', status: 'pending' })
      .mockResolvedValueOnce({ email: 'b@test.com', status: 'pending' });
    const res = makeRes();
    await handler(makeReq({ emails: ['a@test.com', 'b@test.com'], action: 'approve' }), res);
    const data = res.json.mock.calls[0][0];
    expect(data.ok).toBe(true);
    expect(data.successCount).toBe(2);
    expect(data.failCount).toBe(0);
    expect(data.results).toHaveLength(2);
  });

  // 배치: 부분 실패 (존재하지 않는 이메일 포함)
  it('일부 이메일이 존재하지 않으면 부분 실패를 반환한다', async () => {
    mockKv.get
      .mockResolvedValueOnce({ email: 'a@test.com', status: 'pending' })
      .mockResolvedValueOnce(null); // b@test.com 미존재
    const res = makeRes();
    await handler(makeReq({ emails: ['a@test.com', 'b@test.com'], action: 'approve' }), res);
    const data = res.json.mock.calls[0][0];
    expect(data.successCount).toBe(1);
    expect(data.failCount).toBe(1);
    expect(data.results[1].ok).toBe(false);
  });

  // 배치: 병렬 처리에서 결과 순서가 emails 순서와 일치한다 (mock 을 이메일별로 분기 — 호출 순서 무관)
  it('병렬 처리 시 결과 순서가 입력 emails 순서를 보존한다', async () => {
    mockKv.get.mockImplementation((key: string) =>
      key === 'user:miss@test.com'
        ? Promise.resolve(null) // 두 번째 이메일만 미존재
        : Promise.resolve({ email: key.replace('user:', ''), status: 'pending' }),
    );
    const res = makeRes();
    await handler(makeReq({ emails: ['ok1@test.com', 'miss@test.com', 'ok2@test.com'], action: 'approve' }), res);
    const data = res.json.mock.calls[0][0];
    expect(data.results).toHaveLength(3);
    expect(data.results[0].email).toBe('ok1@test.com');
    expect(data.results[0].ok).toBe(true);
    expect(data.results[1].email).toBe('miss@test.com');
    expect(data.results[1].ok).toBe(false); // 순서 보존 — 가운데가 실패
    expect(data.results[2].email).toBe('ok2@test.com');
    expect(data.results[2].ok).toBe(true);
    expect(data.successCount).toBe(2);
    expect(data.failCount).toBe(1);
  });

  // 배치: 빈 배열
  it('빈 emails 배열은 400을 반환한다', async () => {
    const res = makeRes();
    await handler(makeReq({ emails: [], action: 'approve' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  // 배치: 초과 배열 (50건 초과)
  it('50건 초과 시 400을 반환한다', async () => {
    const emails = Array.from({ length: 51 }, (_, i) => `user${i}@test.com`);
    const res = makeRes();
    await handler(makeReq({ emails, action: 'approve' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].error).toContain('50');
  });

  // 배치: 유효하지 않은 이메일 형식
  it('@ 없는 이메일은 400을 반환한다', async () => {
    const res = makeRes();
    await handler(makeReq({ emails: ['valid@test.com', 'invalid'], action: 'approve' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  // 배치: RFC 5322 정규식으로 걸러지는 값 (기존 .includes("@")는 통과시킴)
  it('RFC 5322 정규식에 걸리는 이메일은 400을 반환한다 (bad@ / @.com / TLD 1글자)', async () => {
    for (const badEmail of ['bad@', '@x.com', 'a@b.c']) {
      const res = makeRes();
      await handler(makeReq({ emails: ['valid@test.com', badEmail], action: 'approve' }), res);
      expect(res.status).toHaveBeenCalledWith(400);
    }
  });

  // 단건 하위호환: email 필드로 보내면 기존 응답 형식 유지
  it('단건 email은 기존 응답 형식(message)을 반환한다', async () => {
    mockKv.get.mockResolvedValue({ email: 'user@test.com', status: 'pending' });
    const res = makeRes();
    await handler(makeReq({ email: 'user@test.com', action: 'approve' }), res);
    const data = res.json.mock.calls[0][0];
    expect(data.ok).toBe(true);
    expect(data.message).toBeTruthy();
    expect(data.results).toBeUndefined(); // 배치 응답이 아님
  });
});
