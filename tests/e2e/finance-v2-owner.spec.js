// Local exported UI with deterministic synthetic account; reject all external requests.
const { test, expect } = require('@playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
let server, base;
test.beforeAll(async () => {
  const dist = path.resolve(process.env.FINANCE_E2E_DIST || path.resolve(__dirname, '../../dist'));
  const types={'.html':'text/html','.js':'application/javascript','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.ico':'image/x-icon'};
  server=http.createServer((req,res)=>{
    if(req.url.startsWith('/api/')){res.writeHead(503);return res.end('synthetic API must be intercepted');}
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
test('finance V2 actual web profile, diary, form, payments and reports',async({page},info)=>{
  const user={id:'finance-demo-driver',role:'driver',verification_level:3};
  const context={kind:'trip',id:'t1',label:'Иу → Москва',date:'2026-12-19',vehicles:[{id:'v1',plate:'777 ABC 02'}]};
  const context2={kind:'trip',id:'t2',label:'Алматы → Бишкек',date:'2026-12-20',vehicles:[]};
  const money=(amount)=>({currency:'USD',amount});
  const row={id:'e1',kind:'trip',context,version:1,category:'fuel',amount:'1500.00',currency:'USD',spent_on:'2026-12-19',has_receipt:false};
  await page.addInitScript(u=>{
    localStorage.setItem('ur_reg_token','finance-qa-token');
    localStorage.setItem('ur_session',JSON.stringify({user:u}));
    localStorage.setItem('ur_verification_level','3');
    localStorage.setItem('ur_lang','RU');
  },user);
  const errors=[],summaryFilters=[]; page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url()),p=url.pathname;
    if(url.origin!==base)return route.abort();
    if(!p.startsWith('/api/'))return route.continue();
    let data={ok:true};
    if(p.endsWith('/register/me'))data=user;
    else if(p.endsWith('/users/me'))data={...user,name:'Тест UrTruck',city:'Алматы'};
    else if(p.endsWith('/market/my'))data={my_cargos:[],my_trips:[],my_bids:[],incoming_bids:[],my_deals:[]};
    else if(p.endsWith('/market/my/listings'))data={items:[],total:0,archive_total:0,next_offset:null};
    else if(p.endsWith('/expense-workspace/notebook'))data={trips:[],drivers:[]};
    else if(p.endsWith('/expense-workspace/summary')){summaryFilters.push(url.searchParams.get('context_id'));data={ok:true,count:url.searchParams.has('context_id')?0:1,receipt_count:0,totals:[money('1500.00')],groups:[{context,count:1,receipt_count:0,totals:[money('1500.00')],revenue:{...money('5000.00'),direction:'incoming',version:1},margin:money('3500.00')}],cash:{received:[money('3000.00')],paid:[money('1500.00')],net:[money('1500.00')]},obligations:[{context,direction:'incoming',currency:'USD',agreed:'5000.00',received_or_paid:'3000.00',remaining:'2000.00',overpaid:'0.00',version:1}],categories:[{category:'fuel',...money('1500.00')}],movement_count:1};}
    else if(p.endsWith('/expense-workspace/contexts'))data={ok:true,contexts:[context,context2],next_offset:null};
    else if(p.endsWith('/expense-workspace/entries'))data={ok:true,expenses:[row],next_offset:null};
    else if(p.endsWith('/expense-workspace/movements'))data={ok:true,movements:[{id:'m1',context,direction:'incoming',...money('3000.00'),movement_on:'2026-12-19',comment:'Аванс'}],next_offset:null};
    else if(p.includes('/notifications'))data={notifications:[],unread:0};
    else if(p.includes('/favorites'))data={favorites:[]};
    else if(p.includes('/market/trips'))data={trips:[],total:0};
    else if(p.includes('/market/cargos'))data={cargos:[],total:0};
    return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
  });
  await page.goto(base,{waitUntil:'networkidle'});
  await expect(page.getByTestId('bottom-nav-feed')).toBeVisible({timeout:20000});
  await page.getByTestId('bottom-nav-feed').click();
  await page.getByTestId('feed-menu-btn').click();
  await expect(page.getByTestId('profile-my-expenses')).toBeVisible();
  await page.getByTestId('profile-my-expenses').click();
  await expect(page.getByTestId('book-add-trip')).toBeVisible();
  await expect(page.getByTestId('workspace-mode-driver')).toHaveCount(0);
  await page.getByTestId('book-advanced').click();
  await expect(page.getByTestId('workspace-tab-diary')).toBeVisible();
  await expect(page.getByText('Мои финансы',{exact:true}).last()).toBeVisible();
  await page.screenshot({path:info.outputPath('finance-main.png')});
  await page.getByTestId('workspace-filter').click();
  await page.getByTestId('trip:t2').click();
  await expect(page.getByTestId('workspace-filter')).toContainText('Алматы → Бишкек');
  await expect.poll(()=>summaryFilters.includes('t2')).toBeTruthy();
  await page.getByTestId('workspace-filter').click();
  await page.getByTestId('workspace-context-all').click();
  await page.getByTestId('workspace-add').click();
  await page.getByTestId('trip:t1').click();
  await expect(page.getByTestId('workspace-input-Сумма')).toBeVisible();
  await page.screenshot({path:info.outputPath('finance-expense-form.png')});
  await page.getByTestId('workspace-close').click();
  await page.getByTestId('workspace-add-income').click();
  await page.getByTestId('trip:t1').click();
  await expect(page.getByTestId('workspace-save-payment')).toBeVisible();
  await page.screenshot({path:info.outputPath('finance-income-form.png')});
  await page.getByTestId('workspace-input-Сумма').click();
  await page.screenshot({path:info.outputPath('finance-income-keyboard.png')});
  await page.getByTestId('workspace-close').click();
  await page.getByTestId('workspace-tab-contexts').click();
  await page.screenshot({path:info.outputPath('finance-trips.png')});
  await page.getByTestId('workspace-tab-payments').click();
  await expect(page.getByTestId('workspace-add-payment')).toBeVisible();
  await page.screenshot({path:info.outputPath('finance-payments.png')});
  await page.getByTestId('workspace-tab-reports').click();
  await page.screenshot({path:info.outputPath('finance-reports.png')});
  expect(errors).toEqual([]);
});
