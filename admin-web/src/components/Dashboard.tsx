'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import ControlShell from './ControlShell';

type Activity = {available:boolean;first_day?:string;periods?:Record<string,{total:number;driver:number;client:number}>;screens_today?:Record<string,number>;frequency_today?:{once:number;twice_or_more:number}};
type Metrics = {day:string;counts:Record<string,number>;activity:Activity};
type Snapshot = {generatedAt:string;backend:{ok:boolean;status:string};stats:Record<string,number|null>;presence:{available:boolean;by_role:Record<string,number>;by_platform:Record<string,number>}};
const operational=[['cargos_active','Активные грузы'],['trips_active','Активные рейсы'],['deals_active','Сделки в работе'],['messages_today','Сообщения сегодня (UTC)'],['push_pending','Очередь push'],['push_dead','Ошибки push']] as const;
export default function Dashboard() {
  const [data,setData]=useState<Snapshot|null>(null),[m,setM]=useState<Metrics|null>(null);
  const [error,setError]=useState(false),[loading,setLoading]=useState(false);
  const router=useRouter();
  async function load() {
    setLoading(true);
    try {
      const [a,b]=await Promise.all([fetch('/api/admin/snapshot',{cache:'no-store'}),fetch('/api/admin/metrics',{cache:'no-store'})]);
      if(a.status===401||b.status===401){router.replace('/login');return;}
      if(!a.ok||!b.ok)throw Error('unavailable');
      setData(await a.json());setM(await b.json());setError(false);
    } catch {setError(true);setM(null);setData(null);} finally {setLoading(false);}
  }
  useEffect(()=>{load();const id=setInterval(load,30000);return()=>clearInterval(id);},[]);
  const c=m?.counts;
  const cards=[
    ['accounts','Клиентские аккаунты','роли водитель и грузоотправитель'],
    ['onboarded','Оформление завершено','флаг базового оформления'],
    ['incomplete','Оформление не завершено','среди клиентских аккаунтов'],
    ['review','Требуют проверки','флаг проверки или статус проверки'],
    ['pending_accounts','Клиенты pending','ожидание, причина может различаться'],
    ['guest_unverified','Гости уровня 0','анонимные записи'],
    ['guest_verified','Гости уровня 1+','роль ещё не назначена'],
    ['new_records_today','Новые записи сегодня','дата создания, без старых гостевых записей']
  ];
  return <ControlShell title="Обзор" subtitle="Клиенты, размещения и активность">
    <div className="toolbar"><span>{m?'Дата Алматы '+m.day:'Обновление данных'}</span><button className="refresh" onClick={load} disabled={loading}>Обновить</button></div>
    {error&&<p role="alert">Данные недоступны. Повторите обновление.</p>}
    <p><Link href="/users">Открыть клиентскую базу →</Link></p>
    <section className="metrics-grid">
      <article className="metric-card"><div className="metric-head"><span>Онлайн сейчас</span><em>активность за 90 сек</em></div><strong>{data?.stats.onlineNow??'—'}</strong></article>
      {cards.map(([key,label,hint])=><article className="metric-card" key={key}><div className="metric-head"><span>{label}</span></div><strong>{c?.[key]??'—'}</strong><small>{hint}</small></article>)}
    </section>
    <section className="panel"><h2>Активные клиентские аккаунты</h2>
      <p>Уникальные аккаунты с авторизованной активностью. Фоновый запрос тоже может учитываться.</p>
      {m?.activity.available?<><p>Учёт начат {m.activity.first_day||'—'}. Более ранняя история может быть неполной.</p>
        {['1','7','30'].map(d=><div className="detail-row" key={d}><span>{d==='1'?'Сегодня':d+' дней'}</span><b>{m.activity.periods?.[d]?.total??'—'} · водители {m.activity.periods?.[d]?.driver??'—'} · отправители {m.activity.periods?.[d]?.client??'—'}</b></div>)}
        <h3>Сессии активности сегодня</h3>
        <div className="detail-row"><span>Одна сессия</span><b>{m.activity.frequency_today?.once??'—'}</b></div>
        <div className="detail-row"><span>Две и больше</span><b>{m.activity.frequency_today?.twice_or_more??'—'}</b></div>
        <small>Новая сессия после 30 минут без авторизованной активности. Фоновые запросы могут учитываться.</small>
        <h3>Экраны сегодня</h3>
        {[['feed','Лента'],['border','Граница'],['chat','Сделки и чат'],['work','Мои грузы и рейсы']].map(([k,label])=><div className="detail-row" key={k}><span>{label}</span><b>{m.activity.screens_today?.[k]??0}</b></div>)}
        <small>Уникальные аккаунты с переданным экраном. Старые версии могут не передавать экран.</small></>:<p>Учёт активности пока недоступен.</p>}
    </section>
    <section className="panel"><h2>Размещения клиентов</h2>
      <div className="detail-row"><span>Грузы / отправители</span><b>{c?.cargo_listings??'—'} / {c?.cargo_owners??'—'}</b></div>
      <div className="detail-row"><span>Рейсы / водители</span><b>{c?.trip_listings??'—'} / {c?.trip_owners??'—'}</b></div>
      <small>Все статусы размещений действующих клиентских аккаунтов. Внешняя лента исключена.</small>
    </section>
    <section className="panel"><h2>Операции</h2><div className="metrics-grid">{operational.map(([k,label])=><article className="metric-card" key={k}><span>{label}</span><strong>{data?.stats[k]??'—'}</strong></article>)}</div></section>
  </ControlShell>;
}
