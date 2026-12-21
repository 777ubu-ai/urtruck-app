import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminSession } from '@/lib/session';
import { can } from '@/lib/rbac';
import { audit, requestIp } from '@/lib/audit';
import { fetchControl } from '@/lib/backend';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  const session=verifyAdminSession(req.cookies.get('urtruck_admin_session')?.value);
  if(!session)return NextResponse.json({error:'unauthorized'},{status:401});
  const id=req.nextUrl.searchParams.get('id');
  const allowed=can(session.role,id?'contacts':'users');
  if(!allowed) {
    audit({actor:session.u,role:session.role,action:'clients.denied',success:false,ip:requestIp(req)});
    return NextResponse.json({error:'forbidden'},{status:403});
  }
  if(id&&!/^[a-zA-Z0-9_-]{1,100}$/.test(id))return NextResponse.json({error:'invalid'},{status:400});
  const params=new URLSearchParams();
  for(const key of ['q','role','limit','offset']) {const v=req.nextUrl.searchParams.get(key);if(v)params.set(key,v);}
  const path=id?'/directory/'+encodeURIComponent(id)+'/contacts':'/directory?'+params;
  const data=await fetchControl<Record<string,unknown>>(path);
  audit({actor:session.u,role:session.role,action:id?'clients.contact_view':'clients.list',target:id||'/directory',success:!!data,ip:requestIp(req)});
  if(!data)return NextResponse.json({error:'Данные недоступны'},{status:503});
  return NextResponse.json(data,{headers:{'Cache-Control':'no-store'}});
}
