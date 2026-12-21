import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminSession } from '@/lib/session';
import { can } from '@/lib/rbac';
import { fetchControl } from '@/lib/backend';
export const dynamic='force-dynamic';
export async function GET(req:NextRequest) {
  const session=verifyAdminSession(req.cookies.get('urtruck_admin_session')?.value);
  if(!session)return NextResponse.json({error:'unauthorized'},{status:401});
  if(!can(session.role,'dashboard'))return NextResponse.json({error:'forbidden'},{status:403});
  const data=await fetchControl<Record<string,unknown>>('/metrics');
  return data ? NextResponse.json(data,{headers:{'Cache-Control':'no-store'}}) : NextResponse.json({error:'unavailable'},{status:503});
}
