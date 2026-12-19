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
  const user={id:'border-design-driver',role:'driver',verification_level:3};
  const cp={id:'bahty_pokitu',name:'Бахты - Покиту',name_ru:'Бахты - Покиту',country:'CN'};
  const cp2={id:'kalzhat_dulaty',name:'Калжат - Дулаты',name_ru:'Калжат - Дулаты',country:'CN'};
  const statuses=[{code:'Pending',label:'В очереди'},{code:'Called',label:'Вызван на пункт пропуска'},{code:'AllowedToCross',label:'Пересёк пункт пропуска'},{code:'Cancelled',label:'Пропуск отозван'}];
  const booking={booking_id:'test-booking',plate:'TEST777',checkpoint:cp.name,queue_datetime:'2099-12-21T08:00:00+05:00',status:'in_queue'};
  const live={id:cp.id,name:cp.name,source:'CGR',nearest_booking:'2099-12-21',nearest_booking_free:186,nearest_premium_booking:'2099-12-20',nearest_premium_free:2,current_board_count:296,daily_capacity:270,fetched_at:'2026-12-19T19:56:00Z',booking_calendar:[{date:'2099-12-20',standard_free:0,premium_free:2},{date:'2099-12-21',standard_free:186,premium_free:5}]};
  let queried=[];
  await page.addInitScript(u=>{
    localStorage.setItem('ur_reg_token','border-design-token');
    localStorage.setItem('ur_session',JSON.stringify({user:u}));
    localStorage.setItem('ur_verification_level','3');
    localStorage.setItem('ur_lang','RU');
  },user);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url()),p=url.pathname;
    if(url.origin!==base)return route.abort();
    if(!p.startsWith('/api/'))return route.continue();
    let data={ok:true};
    if(p.endsWith('/register/me'))data=user;
    else if(p.endsWith('/users/me'))data={...user,name:'Тест UrTruck',city:'Алматы'};
    else if(p.endsWith('/borders/catalog'))data={checkpoints:[cp,cp2],countries:[{country:'CN'}]};
    else if(p.endsWith('/borders/context'))data={role:'driver',vehicles:[{id:'v1',license_plate:'TEST777',make:'Volvo',model:'FH'}],deals:[],trips:[]};
    else if(p.endsWith('/borders/lookup'))data={success:true,found:true,...booking,bookings:[booking],checked_at:'2026-12-19T19:56:00Z'};
    else if(p.includes('/borders/live/'))data=live;
    else if(p.endsWith('/borders/online-board')){
      queried.push(url.searchParams.getAll('statuses'));
      const rows=statuses.map((s,i)=>({plate:'TEST'+i,checkpoint:cp.name,date:'21.12.2099',slot:'08:00–09:00',status:s.label})).filter((r,i)=>!url.searchParams.has('statuses')||url.searchParams.getAll('statuses').includes(statuses[i].code));
      data={rows,statuses,total:rows.length,page:1,has_next:false,range_start:1,range_end:rows.length,updated_at:'2026-12-19T19:56:00Z'};
    }
    else if(p.includes('/borders/watch'))data={watches:[]};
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
  await page.getByTestId('border-tab-checkpoints').click();
  const cards=page.getByTestId('border-checkpoint-card');
  await expect(cards).toHaveCount(2);
  await cards.first().getByRole('button').first().click();
  await expect(cards.first().getByText('186 свободных мест')).toBeVisible();
  await page.screenshot({path:info.outputPath('border-checkpoints.png')});
  await cards.first().getByText('Календарь',{exact:true}).click();
  await expect(page.getByTestId('border-calendar-screen')).toBeVisible();
  await expect(page.getByTestId('border-booking-date-card').first()).toBeVisible();
  await page.screenshot({path:info.outputPath('border-calendar.png')});
  await page.getByTestId('border-calendar-screen').getByText('Назад',{exact:true}).click();
  await cards.first().getByText('Открыть табло',{exact:true}).click();
  await expect(page.getByText('TEST0',{exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('border-board.png')});
  await page.getByTestId('border-board-screen').getByRole('button',{name:'В очереди',exact:true}).click();
  await expect.poll(()=>queried.at(-1)).toEqual(['Pending']);
  await expect(page.getByText('TEST1',{exact:true})).toHaveCount(0);
  expect(errors).toEqual([]);
});
