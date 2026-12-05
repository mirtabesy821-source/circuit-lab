const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');

const port = 18736;
const address = '127.0.0.1';
const origin = 'http://' + address + ':' + port;
const page = path.resolve(__dirname, '..', '循图问电-动态助手.html');
const id = 'xiaolu-circuit-preview';
const launch = !process.argv.includes('--no-open');

function openPage() {
  if (!launch) return;
  const edge = [process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean)
    .map(root => path.join(root,'Microsoft','Edge','Application','msedge.exe')).find(file => fs.existsSync(file));
  const browser = edge ? spawn(edge,[origin],{detached:true,stdio:'ignore'})
    : spawn('rundll32.exe',['url.dll,FileProtocolHandler',origin],{detached:true,stdio:'ignore',windowsHide:true});
  browser.on('error', error => console.error('请在浏览器打开 '+origin+'。'+error.message));
  browser.unref();
}

const server = http.createServer((req,res) => {
  if (req.headers.host!==address+':'+port || (req.method!=='GET' && req.method!=='HEAD') || req.url!=='/') {
    res.writeHead(404).end(); return;
  }
  fs.stat(page,(err,info) => {
    if (err) { res.writeHead(500,{'Content-Type':'text/plain; charset=utf-8'}).end('无法打开网页文件。'); return; }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Length':info.size,
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Xiaolu-Preview':id});
    if (req.method==='HEAD') {res.end();return;}
    const file=fs.createReadStream(page);
    file.on('error', error=>res.destroy(error));
    res.on('close',()=>file.destroy());
    file.pipe(res);
  });
});
server.on('error', async error => {
  if (error.code==='EADDRINUSE') {
    try {
      const response=await fetch(origin,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(1800)});
      if (response.headers.get('x-xiaolu-preview')===id) {openPage();return;}
    } catch(probeError) {console.error(probeError.message);}
  }
  console.error('本机预览启动失败。'+error.message);
  process.exitCode=1;
});
server.listen(port,address,()=>{
  console.log('循图问电已就绪。'+origin+'\n课堂结束后可以关闭此窗口。');
  openPage();
});
