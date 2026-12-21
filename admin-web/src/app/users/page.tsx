'use client';
import { useEffect, useState } from 'react';
import ControlShell from '@/components/ControlShell';
type Client = {id:string; full_name:string; role:string; phone_masked:string|null; has_email:boolean; status:string; basic_onboarding_completed:number; created_at:string};
type Contacts = {phone:string|null; login_email:string|null; contact_email:string|null};
export default function Page() {
  const [q,setQ]=useState(''),[query,setQuery]=useState(''),[role,setRole]=useState(''),[offset,setOffset]=useState(0);
  const [rows,setRows]=useState<Client[]>([]),[total,setTotal]=useState<number|null>(null);
  const [selected,setSelected]=useState<Client|null>(null),[contact,setContact]=useState<Contacts|null>(null);
  const [error,setError]=useState(''),[loading,setLoading]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    setLoading(true);setError('');setRows([]);setTotal(null);setSelected(null);setContact(null);
    const p=new URLSearchParams({q:query,role,offset:String(offset),limit:'50'});
    fetch('/api/admin/clients?'+p,{signal:controller.signal,cache:'no-store'}).then(async r=>{
      if(!r.ok)throw Error('Не удалось загрузить клиентов');return r.json();
    }).then(d=>{setRows(d.users);setTotal(d.total)}).catch(e=>{if(!controller.signal.aborted)setError(e.message)}).finally(()=>{if(!controller.signal.aborted)setLoading(false)});
    return ()=>controller.abort();
  },[query,role,offset]);
  async function reveal(id:string) {
    try {
      const r=await fetch('/api/admin/clients?id='+encodeURIComponent(id),{cache:'no-store'});
      if(!r.ok)throw Error('Контакты недоступны. Проверьте доступ и журнал аудита.');
      const data=await r.json();
      setSelected(current=>{if(current?.id===id)setContact(data);return current});
    } catch(e){setError((e as Error).message)}
  }
  return <ControlShell title="Клиентская база" subtitle="Водители и грузоотправители">
    <form className="toolbar" onSubmit={e=>{e.preventDefault();setOffset(0);setQuery(q)}}>
      <input aria-label="Поиск" placeholder="Имя, телефон или почта" value={q} onChange={e=>setQ(e.target.value)}/>
      <select aria-label="Роль" value={role} onChange={e=>{setRole(e.target.value);setOffset(0)}}>
        <option value="">Все роли</option><option value="driver">Водители</option><option value="client">Грузоотправители</option>
      </select><button className="refresh">Найти</button>
    </form>
    {error && <p role="alert">{error}</p>}
    <section className="panel"><p>Найдено {total??'—'}</p>{loading&&<p>Загрузка…</p>}
      {rows.map(row=><button key={row.id} className="client-row" onClick={()=>{setSelected(row);setContact(null);setError('')}}>
        <b>{row.full_name||'Имя не указано'}</b><span>{row.role==='driver'?'Водитель':'Грузоотправитель'}</span>
        <span>{row.phone_masked||'Телефон не указан'}</span><span>{row.has_email?'Есть email':'Нет email'}</span>
      </button>)}
      <div className="toolbar"><button disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-50))}>Назад</button>
      <button disabled={total===null||offset+50>=total} onClick={()=>setOffset(offset+50)}>Далее</button></div>
    </section>
    {selected&&<section className="panel"><button onClick={()=>{setSelected(null);setContact(null)}}>Закрыть</button>
      <h2>{selected.full_name||'Клиент'}</h2><p>Статус {selected.status}</p>
      <p>Оформление {selected.basic_onboarding_completed?'завершено':'не завершено'}</p><p>Дата регистрации {selected.created_at}</p>
      {contact?<><p>Телефон {contact.phone||'Не указан'}</p><p>Email входа {contact.login_email||'Не указан'}</p><p>Контактный email {contact.contact_email||'Не указан'}</p></>:<button onClick={()=>reveal(selected.id)}>Открыть контакты</button>}
    </section>}
  </ControlShell>;
}
