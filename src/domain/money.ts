export const MAX_CENTS = 9_999_999;

export type ParseMoneyResult = { ok: true; cents: number } | { ok: false; error: string };

/** 元字符串 → 整数分（字符串拆分，禁止浮点） */
export function parseYuanToCents(input: string): ParseMoneyResult {
  const s = input.trim();
  if (!s) return { ok: false, error: '请输入金额' };
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(s)) return { ok: false, error: '金额格式不对（最多 5 位整数、2 位小数）' };
  const [intPart, decPart = ''] = s.split('.');
  const cents = Number(intPart) * 100 + Number((decPart + '00').slice(0, 2));
  if (!Number.isInteger(cents) || cents <= 0) return { ok: false, error: '金额必须大于 0' };
  if (cents > MAX_CENTS) return { ok: false, error: '金额不能超过 99999.99' };
  return { ok: true, cents };
}

export function formatCents(cents: number): string {
  const neg = cents < 0;
  const v = Math.abs(Math.round(cents));
  const yuan = Math.floor(v / 100);
  const fen = String(v % 100).padStart(2, '0');
  return `${neg ? '-' : ''}¥${yuan}.${fen}`;
}
