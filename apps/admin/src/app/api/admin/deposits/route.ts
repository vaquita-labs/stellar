import { type NextRequest, NextResponse } from 'next/server';
import { adminRequestOk } from '@/lib/adminSecret';
import { getServerEnv } from '@/core-ui/config/serverEnv';

// GET /api/admin/deposits?network=<name> — every user's deposits, fetched
// server-side. The API's `/deposit/admin/network/:name/complete` lists all
// deposits, so it wants `x-admin-secret`; the browser asks this route with its
// session cookie and the secret is added here (it never reaches the browser).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!(await adminRequestOk(req))) {
    return NextResponse.json({ status: 'error', message: 'Forbidden' }, { status: 403 });
  }

  const network = req.nextUrl.searchParams.get('network') ?? '';
  if (!network) {
    return NextResponse.json({ status: 'error', message: 'network is required' }, { status: 400 });
  }

  const env = getServerEnv();
  const response = await fetch(
    `${env.SERVICES_URL}/api/v1/deposit/admin/network/${encodeURIComponent(network)}/complete`,
    { headers: { 'x-admin-secret': env.ADMIN_SECRET }, cache: 'no-store' },
  );

  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    return NextResponse.json(
      { status: 'error', message: data?.message ?? `Deposits request failed (${response.status})` },
      { status: response.ok ? 502 : response.status },
    );
  }
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
}
