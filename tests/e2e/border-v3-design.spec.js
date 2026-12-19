// Local exported UI with deterministic synthetic account; reject all external requests.
const { test, expect } = require('@playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
let server, base;
test.beforeAll(async () => {
  const dist = path.resolve(process.env.BORDER_E2E_DIST || path.resolve(__dirname, '../../dist'));
  const types={'.html':'text/html','.js':'application/javascript','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.ico':'image/x-icon'};
  server=http.createServer((req,res)=>{
    if(req.url.startsWith('/api/')){res.writeHead(503);return res.end('synthetic Border API must be intercepted');}
    let p=path.resolve(dist,'.'+decodeURIComponent(req.url.split('?')[0]));
    if(p!==dist&&!p.startsWith(dist+path.sep)){res.writeHead(403);return res.end();}
    if(!fs.existsSync(p)||!fs.statSync(p).isFile())p=path.join(dist,'index.html');
    res.writeHead(200,{'Content-Type':types[path.extname(p)]||'application/octet-stream'});
    fs.createReadStream(p).pipe(res);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>{if(server) await new Promise(r=>server.close(r));});
test.use({viewport:{width:390,height:844},serviceWorkers:'block',video:'off',trace:'off'});
test('Border V3 renders and navigates vehicles, checkpoints, calendar and board', async ({page},info)=>{
  let fixtureRole='driver';
  const user={id:'border-design-driver',role:'driver',verification_level:3};
  const cp={id:'bahty_pokitu',name:'Бахты - Покиту',name_ru:'Бахты - Покиту',country:'CN'};
  const cp2={id:'kalzhat_dulaty',name:'Калжат - Дулаты',name_ru:'Калжат - Дулаты',country:'CN'};
  const statuses=[{code:'Pending',label:'В очереди'},{code:'Called',label:'Вызван на пункт пропуска'},{code:'AllowedToCross',label:'Пересёк пункт пропуска'},{code:'Cancelled',label:'Пропуск отозван'}];
  const booking={booking_id:'test-booking',plate:'TEST777',checkpoint:cp.name,queue_datetime:'2099-12-21T08:00:00+05:00',status:'in_queue'};
  const live={id:cp.id,name:cp.name,source:'CGR',nearest_booking:'2099-12-21',nearest_booking_free:186,nearest_premium_booking:'2099-12-20',nearest_premium_free:2,current_board_count:296,daily_capacity:270,fetched_at:'2026-12-19T19:56:00Z',booking_calendar:[{date:'2099-12-20',standard_free:0,premium_free:2},{date:'2099-12-21',standard_free:186,premium_free:5},{date:'2099-12-22',is_day_off:true,standard_free:0,premium_free:0},{date:'2100-01-03',standard_free:7,premium_free:1}]};
  let queried=[], liveFailure=null, liveDelayMs=0, reminderWrites=0, enabledReminders=[];
  await page.addInitScript(u=>{
    localStorage.setItem('ur_reg_token','border-design-token');
    const query=new URL(location.href).searchParams;
    const role=query.get('fixtureRole')||u.role;
    localStorage.setItem('ur_session',JSON.stringify({user:{...u,role}}));
    if(query.get('fixtureTheme')==='dark')localStorage.setItem('ur_theme','dark');
    localStorage.setItem('ur_verification_level','3');
    localStorage.setItem('ur_lang','RU');
  },user);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url()),p=url.pathname;
    if(url.origin!==base)return route.abort();
    if(!p.startsWith('/api/'))return route.continue();
    let data={ok:true};
    if(p.endsWith('/register/me'))data={...user,role:fixtureRole};
    else if(p.endsWith('/users/me'))data={...user,role:fixtureRole,name:'Тест UrTruck',city:'Алматы'};
    else if(p.endsWith('/borders/catalog'))data={checkpoints:[cp,cp2],countries:[{country:'CN'}]};
    else if(p.endsWith('/borders/context'))data=fixtureRole==='driver'
      ? {role:'driver',vehicles:[{id:'v1',license_plate:'TEST777',make:'Volvo',model:'FH'}],deals:[],trips:[]}
      : {role:'client',vehicles:[],deals:[{deal_id:'shipper-deal-1',from_city:'Алматы',to_city:'Хоргос',driver_name:'QA Driver',make:'Volvo',model:'FH',plate:'TEST777',chat_room_id:'qa-room',location:{updated_at:'2026-12-19T19:56:00Z'}}],trips:[]};
    else if(p.endsWith('/borders/lookup'))data={success:true,found:true,...booking,bookings:[booking],checked_at:'2026-12-19T19:56:00Z'};
    else if(p.includes('/borders/live/')){if(liveDelayMs)await new Promise(resolve=>setTimeout(resolve,liveDelayMs));if(liveFailure==='offline')return route.abort('internetdisconnected');if(liveFailure==='error')return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:'Synthetic CGR unavailable'})});data=live;}
    else if(p.endsWith('/borders/online-board')){
      queried.push(url.searchParams.getAll('statuses'));
      const rows=statuses.map((s,i)=>({plate:'TEST'+i,checkpoint:cp.name,date:'21.12.2099',slot:'08:00–09:00',status:s.label})).filter((r,i)=>!url.searchParams.has('statuses')||url.searchParams.getAll('statuses').includes(statuses[i].code));
      data={rows,statuses,total:rows.length,page:1,has_next:false,range_start:1,range_end:rows.length,updated_at:'2026-12-19T19:56:00Z'};
    }
    else if(p.includes('/borders/watch'))data={watches:[]};
    else if(p.includes('/borders/booking-reminders/'))data={booking_id:booking.booking_id,plate:booking.plate,checkpoint:booking.checkpoint,queue_datetime:booking.queue_datetime,status:booking.status,options:[10080,2880,1440,720,120,60].map(minutes=>({minutes,enabled:enabledReminders.includes(minutes),status:enabledReminders.includes(minutes)?'pending':'disabled',due_at:enabledReminders.includes(minutes)?'2099-12-20T08:00:00+05:00':null}))};
    else if(p.endsWith('/borders/booking-reminders')&&route.request().method()==='PUT'){const body=JSON.parse(route.request().postData()||'{}');reminderWrites++;enabledReminders=body.lead_minutes||[];data={booking_id:body.booking_id,plate:body.plate,checkpoint:body.checkpoint,queue_datetime:body.queue_datetime,status:body.status,options:[10080,2880,1440,720,120,60].map(minutes=>({minutes,enabled:enabledReminders.includes(minutes),status:enabledReminders.includes(minutes)?'pending':'disabled',due_at:enabledReminders.includes(minutes)?'2099-12-20T08:00:00+05:00':null}))};}
    else if(p.includes('/favorites'))data={favorites:[]};
    else if(p.includes('/notifications'))data={notifications:[],unread:0};
    else if(p.endsWith('/market/my'))data={my_cargos:[],my_trips:[],my_bids:[],incoming_bids:[],my_deals:[]};
    else if(p.includes('/market/trips'))data={trips:[],total:0};
    else if(p.includes('/market/cargos'))data={cargos:[],total:0};
    return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
  });
  await page.goto(base,{waitUntil:'networkidle'});
  await page.getByTestId('bottom-nav-queue').click();
  await expect(page.getByTestId('border-screen-v2')).toBeVisible();
  await expect(page.getByText('TEST777',{exact:true}).first()).toBeVisible();
  await page.screenshot({path:info.outputPath('border-vehicles.png')});
  await page.getByTestId('border-plate-input').fill('TEST777');
  await page.getByTestId('border-plate-check').click();
  await page.getByTestId('border-manual-open-booking').click();
  const detail=page.getByTestId('border-booking-detail');
  await expect(detail.getByTestId('border-booking-countdown')).toHaveText(/\d+\s*(д|ч|мин)/);
  await expect(detail.getByText('В очереди',{exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('border-booking-detail.png')});
  await detail.getByRole('button',{name:'Следить за изменением статуса'}).click();
  const reminders=page.getByTestId('border-notifications-screen');
  await expect(reminders.getByTestId('border-reminder-10080')).toBeVisible();
  await reminders.getByTestId('border-reminder-10080').click();
  await expect(reminders.getByTestId('border-reminder-10080')).toHaveAttribute('aria-checked','true');
  await reminders.getByTestId('border-reminder-10080').click();
  await expect.poll(()=>reminderWrites).toBe(2);
  await expect(reminders.getByTestId('border-reminder-10080')).toHaveAttribute('aria-checked','false');
  await page.screenshot({path:info.outputPath('border-reminders.png')});
  await reminders.getByRole('button',{name:'Назад'}).click();
  await detail.getByRole('button',{name:'Назад'}).click();
  await page.getByTestId('border-tab-checkpoints').click();
  const cards=page.getByTestId('border-checkpoint-card');
  await expect(cards).toHaveCount(2);
  await cards.first().getByRole('button').first().click();
  await expect(cards.first().getByText('186 свободных мест')).toBeVisible();
  await page.screenshot({path:info.outputPath('border-checkpoints.png')});
  await cards.first().getByText('Календарь',{exact:true}).click();
  await expect(page.getByTestId('border-calendar-screen')).toBeVisible();
  await expect(page.getByTestId('border-booking-date-card').first()).toBeVisible();
  const calendar=page.getByTestId('border-booking-calendar');
  await expect(calendar.getByTestId('border-calendar-weekday')).toHaveCount(7);
  const cardFor=(day)=>calendar.getByTestId('border-booking-date-card').filter({has:page.getByText(String(day),{exact:true})});
  await expect(cardFor(20).getByText('0',{exact:true})).toBeVisible();
  await expect(cardFor(21).getByText('186')).toBeVisible();
  await expect(cardFor(22).getByText('×',{exact:true})).toBeVisible();
  await expect(cardFor(23).getByText('—',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'100 МРП'}).click();
  await expect(cardFor(20).getByText('2',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'1 МРП'}).click();
  for (const width of [320,390,1440]) {
    await page.setViewportSize({width,height:900});
    const box=await page.getByTestId('border-calendar-screen').boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x+box.width).toBeLessThanOrEqual(width+1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  }
  await page.setViewportSize({width:390,height:900});
  await page.screenshot({path:info.outputPath('border-calendar-7col-390.png'),fullPage:true});
  const nextMonth=page.getByRole('button',{name:'Следующий месяц'});
  await nextMonth.click();
  await expect(calendar.getByTestId('border-booking-date-card')).toHaveCount(31);
  await page.getByRole('button',{name:'Предыдущий месяц'}).click();
  liveDelayMs=600;
  await page.getByTestId('border-calendar-refresh').click();
  await expect(page.getByTestId('border-calendar-loading')).toBeVisible();
  await expect(page.getByTestId('border-calendar-loading')).toBeHidden();
  liveDelayMs=0;
  liveFailure='offline';
  await page.getByTestId('border-calendar-refresh').click();
  await expect(page.getByTestId('border-calendar-retry')).toBeVisible();
  await page.screenshot({path:info.outputPath('border-calendar-offline.png'),fullPage:true});
  liveFailure='error';
  await page.getByTestId('border-calendar-retry').click();
  await expect(page.getByTestId('border-calendar-retry')).toBeVisible();
  await page.screenshot({path:info.outputPath('border-calendar-error.png'),fullPage:true});
  liveFailure=null;
  await page.getByTestId('border-calendar-retry').click();
  await expect(page.getByTestId('border-booking-date-card')).toHaveCount(31);
  await page.screenshot({path:info.outputPath('border-calendar.png')});
  await page.getByTestId('border-calendar-screen').getByText('Назад',{exact:true}).click();
  await cards.first().getByText('Открыть табло',{exact:true}).click();
  await expect(page.getByText('TEST0',{exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('border-board.png')});
  await page.getByTestId('border-board-screen').getByRole('button',{name:'В очереди',exact:true}).click();
  await expect.poll(()=>queried.at(-1)).toEqual(['Pending']);
  await expect(page.getByText('TEST1',{exact:true})).toHaveCount(0);
  fixtureRole='client';
  await page.goto(base+'/?fixtureRole=client&fixtureTheme=dark',{waitUntil:'networkidle'});
  await page.getByTestId('bottom-nav-queue').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await expect(page.getByTestId('border-shipper-deals-card')).toBeVisible();
  await expect(page.getByTestId('border-shipper-deal-row')).toContainText('TEST777');
  await expect(page.getByTestId('border-gps-card')).toBeVisible();
  await expect(page.getByTestId('border-gps-card')).toContainText(/GPS/);
  await page.screenshot({path:info.outputPath('border-shipper-gps-dark.png'),fullPage:true});
  expect(errors).toEqual([]);
});
