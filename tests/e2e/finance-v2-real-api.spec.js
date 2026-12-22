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
test('finance V2 saves real API transactions and restores journal after reload', async ({page},info)=>{
  const port=process.env.FINANCE_BRIDGE_PORT;
  test.skip(!port, 'requires isolated local finance bridge');
  if(!/^\d+$/.test(port)) throw Error('invalid local port');
  const apiBase='http://127.0.0.1:'+port+'/workspace';
  const result=async path=>{const r=await fetch(apiBase+path);expect(r.ok).toBeTruthy();return r.json();};
  const user={id:'driver',role:'driver',verification_level:3};
  await page.addInitScript(u=>{
    localStorage.setItem('ur_reg_token','finance-qa-token');
    localStorage.setItem('ur_session',JSON.stringify({user:u}));
    localStorage.setItem('ur_verification_level','3');
    localStorage.setItem('ur_lang','RU');
  },user);
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url()),p=url.pathname;
    if(url.origin!==base)return route.abort();
    if(!p.startsWith('/api/'))return route.continue();
    if(p.startsWith('/api/v1/expense-workspace/')){
      const req=route.request();
      const r=await fetch(apiBase+p.slice('/api/v1/expense-workspace'.length)+url.search,
        {method:req.method(),headers:{'Content-Type':'application/json'},body:req.postData()||undefined});
      return route.fulfill({status:r.status,contentType:'application/json',body:await r.text()});
    }
    let data={ok:true};
    if(p.endsWith('/register/me'))data=user;
    else if(p.endsWith('/users/me'))data={...user,name:'Тест UrTruck',city:'Алматы'};
    else if(p.endsWith('/market/my'))data={my_cargos:[],my_trips:[],my_bids:[],incoming_bids:[],my_deals:[]};
    else if(p.endsWith('/market/my/listings'))data={items:[],total:0,archive_total:0,next_offset:null};
    else if(p.includes('/notifications'))data={notifications:[],unread:0};
    else if(p.includes('/favorites'))data={favorites:[]};
    else if(p.includes('/market/trips'))data={trips:[],total:0};
    else if(p.includes('/market/cargos'))data={cargos:[],total:0};
    return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
  });
  const open=async()=>{
    await page.goto(base,{waitUntil:'networkidle'});
    await expect(page.getByTestId('bottom-nav-feed')).toBeVisible({timeout:20000});
    await page.getByTestId('bottom-nav-feed').click();
    await page.getByTestId('feed-menu-btn').click();
    await page.getByTestId('profile-my-expenses').click();
    await expect(page.getByTestId('book-add-trip')).toBeVisible();
    await expect(page.getByTestId('workspace-mode-driver')).toHaveCount(0);
    await page.getByTestId('book-advanced').click();
    await expect(page.getByTestId('workspace-add')).toBeVisible();
  };
  await open();
  await page.getByTestId('workspace-add').click();
  await page.getByTestId('trip:t1').click();
  await page.getByTestId('workspace-input-Сумма').fill('1500');
  await page.getByTestId('workspace-save').click();
  await expect.poll(async()=>(await result('/summary?currency=KZT')).cash.paid).toEqual([{currency:'KZT',amount:'1500.00'}]);
  await expect(page.getByTestId('workspace-save')).toBeHidden();
  await page.getByTestId('workspace-add-income').click();
  await page.getByTestId('trip:t1').click();
  await page.getByTestId('workspace-input-Сумма').fill('3000');
  await page.getByTestId('workspace-save-payment').click();
  await expect.poll(async()=>(await result('/summary?currency=KZT')).cash.net).toEqual([{currency:'KZT',amount:'1500.00'}]);
  await expect(page.getByTestId('workspace-save-payment')).toBeHidden();
  await open();
  await expect(page.locator('[data-testid^="workspace-journal-"]')).toHaveCount(2);
  await page.screenshot({path:info.outputPath('finance-real-api-persisted.png')});
});
