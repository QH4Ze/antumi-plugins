import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readIndex } from './index.mjs'

// Each one notifies the author once (milestones.mjs): at most eight times in a plugin's life.
export const STEPS = [50, 100, 500, 1000, 5000, 10000, 50000, 100000]
const CHROME = process.env.CHROME ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome')

export const reached = (downloads, steps) => steps.filter((step) => step <= downloads).at(-1) ?? 0

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

// One dot per download (or per few, past 10,000), the last one ringed. From 1,000 on there are enough
// dots to draw the plugin's own logo with. Everything from the plugin is escaped: anyone can list one.
export function posterHtml({ plugin, n, at }) {
const icon = plugin.icon?.data ?? 'data:image/svg+xml;base64,' + Buffer.from(plugin.icon
  ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="400" height="400"><path d="${esc(plugin.icon.path)}" ${plugin.icon.fill ? 'fill="#080808"' : 'fill="none" stroke="#080808" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"'}/></svg>`
  : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="400" height="400"><circle cx="10" cy="10" r="7"/></svg>').toString('base64')
const per = Math.ceil(n / 10000), dots = Math.round(n / per)
const cols = { 50: 10, 100: 10, 500: 25, 1000: 40, 5000: 100, 10000: 100 }[dots] ?? Math.ceil(Math.sqrt(dots))
const data = JSON.stringify({ dots, cols, icon }).replace(/</g, '\\u003c')
return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}body{width:1080px;height:1440px;background:#f8f8f8;color:#080808;font-family:-apple-system,'PingFang SC','Noto Sans CJK SC',sans-serif;padding:72px 80px;display:flex;flex-direction:column}
header{display:flex;align-items:center;gap:20px}header img{width:64px;height:64px;object-fit:contain}h1{font-size:40px;font-weight:600}.by{margin-left:auto;font-size:28px;color:#666}
.field{flex:1;display:flex;align-items:center;min-height:0}canvas{max-width:920px;max-height:760px;display:block;margin:auto}
.n{font-size:196px;line-height:.95;font-weight:700;letter-spacing:-.045em;margin-left:-10px;font-variant-numeric:tabular-nums}
.what{font-size:44px;font-weight:600;margin-top:40px}.each{font-size:26px;color:#666;margin-top:12px}
footer{display:flex;align-items:center;gap:14px;margin-top:44px;font-size:26px;color:#666}footer img{width:44px;height:44px}footer b{color:#080808;font-weight:600}footer time{margin-left:auto}
</style><header><img src="${esc(icon)}"><h1>${esc(plugin.name)}</h1><span class="by">作者 ${esc(plugin.author)}</span></header>
<div class="field"><canvas></canvas></div>
<div class="n">${n.toLocaleString('en-US')}</div><div class="what">次下载，谢谢每一位用它的人</div><div class="each">上面每个点是 ${per} 次下载，橙色的圆环是第 ${n.toLocaleString('en-US')} 次</div>
<footer><img src="data:image/png;base64,${readFileSync(new URL('./antumi-icon.png', import.meta.url)).toString('base64')}"><span><b>Antumi</b> 插件市场</span><time>截至 ${esc(at.slice(0, 10))}</time></footer>
<script>
const {dots,cols,icon}=${data},rows=Math.ceil(dots/cols),c=document.querySelector('canvas'),W=1840,s=W/cols,g=c.getContext('2d');c.width=W;c.height=rows*s
const im=new Image();im.onload=()=>{
  // Enough dots to draw with: the plugin's own logo, in its own colours, made of downloads.
  let px=null,k=Math.floor(Math.min(cols,rows)*.8)
  if(dots>=1000){const t=document.createElement('canvas');t.width=t.height=k;const q=t.getContext('2d');q.imageSmoothingQuality='high';const f=Math.min(k/im.width,k/im.height),w=im.width*f,h=im.height*f;q.drawImage(im,(k-w)/2,(k-h)/2,w,h);px=q.getImageData(0,0,k,k).data}
  const ox=Math.floor((cols-k)/2),oy=Math.floor((rows-k)/2)
  for(let i=0;i<dots;i++){const x=i%cols,y=Math.floor(i/cols);let col=px?'#d9d9d9':'#080808',r=px?.27:.36
    if(px&&x>=ox&&x<ox+k&&y>=oy&&y<oy+k){const o=((y-oy)*k+x-ox)*4;if(px[o+3]>110){col='rgb('+px[o]+','+px[o+1]+','+px[o+2]+')';r=.43}}
    g.beginPath();const cx=(x+.5)*s,cy=(y+.5)*s
    if(i===dots-1){g.lineWidth=Math.max(s*.14,5);g.strokeStyle='#c2542d';g.arc(cx,cy,Math.max(s*.36,13)-g.lineWidth/2,0,7);g.stroke()}else{g.fillStyle=col;g.arc(cx,cy,s*r,0,7);g.fill()}}
};im.src=icon
</script></html>`
}

export function renderPoster(input, out) {
  const directory = mkdtempSync(path.join(tmpdir(), 'poster-'))
  const page = path.join(directory, 'poster.html')
  try {
    writeFileSync(page, posterHtml(input))
    execFileSync(CHROME, ['--headless=new', `--user-data-dir=${path.join(directory, 'chrome')}`, '--no-first-run', '--hide-scrollbars', '--force-device-scale-factor=2', '--window-size=1080,1440', '--virtual-time-budget=3000', `--screenshot=${path.resolve(out)}`, pathToFileURL(page).href], { stdio: 'ignore', timeout: 60_000 })
  } finally { rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
}

// node market/poster.mjs <plugin id> [milestone] [output.png]
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [id, wanted, output] = process.argv.slice(2)
  const { STATS_URL } = await import('./stats.mjs')
  const response = await fetch(STATS_URL)
  if (!response.ok) throw new Error(`The published stats could not be read: status ${response.status}`)
  const stats = await response.json()
  const plugin = (await readIndex()).plugins.find((entry) => entry.id === id)
  if (!plugin) throw new Error(`No listed plugin ${id}`)
  const downloads = stats.plugins[id]?.downloads ?? 0
  const n = wanted ? Number(wanted) : reached(downloads, STEPS)
  if (!Number.isInteger(n) || n < 1 || n > downloads) throw new Error(`${id} has ${downloads} downloads: milestone not reached`)
  const file = output ?? `${id}-${n}.png`
  renderPoster({ plugin, n, at: stats.at }, file)
  console.log(file)
}
