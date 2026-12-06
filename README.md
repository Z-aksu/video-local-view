# Video Open

一个本地视频目录浏览器。安装后可在任意目录运行 `video-open`，递归查看视频文件，并在浏览器内用单个播放器切换播放。视频由本机 Express 服务按需流式读取，不会先把整个文件加载到服务器内存；刷新页面可恢复当前视频的播放位置，仍需手动点击播放。

## 环境要求

- Node.js 18 或更高版本
- npm

## 安装为全局命令

从 npm 全局安装：

```powershell
npm install -g '@aksu/video-open'
```

如果从源码试用，可改为在项目目录中执行：

```powershell
npm install
npm run build
npm link
```

然后进入想浏览的视频文件夹并启动：

```powershell
cd "D:\视频资料"
video-open
```

浏览器会自动打开本地页面。默认允许局域网访问，不需要传 `--lan`；同一局域网的手机打开终端显示的 `LAN access:` 地址即可。按 `Ctrl+C` 可停止服务。

也可以指定另一个目录：

```powershell
video-open --dir "D:\课程视频"
video-open -d .\lessons --no-open
```

路径可使用绝对路径或相对于命令当前目录的路径；含空格时请加引号。运行 `video-open --help` 查看全部参数。

## 使用 PM2 后台运行

在项目根目录安装依赖并构建前端。如果尚未安装 PM2，先执行 `npm install -g pm2`。

```powershell
npm ci
npm run build
```

项目根目录已提供 `ecosystem.config.cjs`。启动前将 `cwd` 改为要浏览的视频目录；`script` 根据配置文件所在目录生成入口的绝对路径，不受 `cwd` 影响。

```javascript
const path = require("node:path")

module.exports = {
  apps: [{
    name: "video-open",
    script: path.join(__dirname, "bin/video-open.js"),
    cwd: "D:/macbit-store/本地视频",
    args: ["--no-open"],
  }],
}
```

`--no-open` 避免后台启动或重启时自动打开浏览器。默认同时支持本机和局域网访问，从 `31221` 端口开始尝试，实际地址以日志中的 `Open:` 和 `LAN access:` 为准。如需仅本机访问，将 `args` 改为 `["--no-open", "--host", "127.0.0.1"]`。

如果 PM2 仍在管理改名前的进程，先执行 `pm2 delete video-local-view`，再从新项目根目录按配置启动：

```powershell
pm2 start ecosystem.config.cjs
pm2 list
pm2 logs video-open
```

日常管理命令：

```powershell
pm2 restart ecosystem.config.cjs
pm2 stop video-open
pm2 delete video-open
```

如果修改了 `script` 或 `cwd`，先删除旧进程再按配置启动，让 PM2 重新解析入口和工作目录。

## 视频管理后台

启动后打开控制台显示的 `Manage` 地址（通常是 `http://127.0.0.1:31221/admin/`），即可直接管理视频。播放页在 `/`。同一浏览器通过同一服务地址打开两个页面时，会共用青山或水墨主题偏好。

后台可浏览和搜索当前目录、创建文件夹、批量选择视频上传，以及预览、重命名、移动和删除视频。手机上用面包屑浏览目录，底部按钮上传到当前目录。上传失败可以重试，遇到同名文件可以改名再传。播放页使用现有的刷新按钮重新扫描目录。

- 默认每个视频最多上传 4 GiB，可通过 `VIDEO_VIEW_ADMIN_MAX_UPLOAD_MB` 设置单文件上限，单位为 MiB。后台校验视频扩展名和文件头，预览仍取决于浏览器对编码的支持。
- 删除会把文件移入视频根目录的 `.video/trash`，需要恢复时可从服务端文件系统移回视频目录。文件移动和上传使用支持硬链接的文件系统（例如 NTFS），移动目标需在同一文件系统。
- 默认仅允许本机访问。用 `--lan` 启动后，手机可以打开控制台打印的局域网 IP 地址并在末尾加上 `/admin/`。能访问该地址的设备都可以管理视频，请仅在信任的局域网内使用。

## 界面语言

语言通过视频目录下的 `.video/config.json` 配置，界面不提供语言切换入口：

```json
{
  "language": "en",
  "blurLockScreen": false,
  "lockPassword": ""
}
```

- `language` 只支持 `"en"`（英文，默认）和 `"zh"`（中文）。设置为 `"zh"` 后，页面、播放器控件、主题菜单、截图提示和锁屏日历使用中文。
- 首次启动自动创建配置；已有配置缺少 `language` 时自动补入 `"en"`，保留密码、锁屏开关和其他字段。
- 不支持的语言值会阻止启动，控制台列出 `en (English), zh (中文)`，不会覆盖原配置。每次正常启动也会打印当前语言和可选值。
- 修改后请**重启服务并刷新页面**。文件名和路径保持原样。

## 失焦锁屏

启动服务时，会在视频目录下自动创建 `.video/config.json`（使用 `--dir` 时，在该参数指定的视频目录下创建）：

```json
{
  "language": "en",
  "blurLockScreen": false,
  "lockPassword": ""
}
```

- `blurLockScreen: true`：点击其他软件、切换窗口或标签页、最小化浏览器时，立即遮住整个页面并暂停视频和声音。回到页面后保持锁定；刷新也保持锁定。
- 点击锁屏页上的**时间数字**恢复。`lockPassword` 默认为空，点击即可恢复；手动设置密码（例如 `"0042"`）后，点击时间展开输入框，验证通过后恢复。已有密码、开关和额外配置字段不会被覆盖。
- 解锁保留当前视频和进度；锁屏前正在播放则尝试继续播放，原来已暂停则保持暂停。
- 锁屏的颜色、字体和日历随当前主题变化，兼容森林、水墨主题以及网页全屏、原生全屏、移动端。
- `blurLockScreen` 默认是 `false`，自动锁屏默认关闭；需要时手动改为 `true`。修改配置后请**重启服务并刷新页面**。

这是浏览器内的内容遮挡，适合临时隐藏画面，不会改变本地视频服务的访问方式。点击地址栏也可能导致页面失焦，单纯移出鼠标不会触发。

## 支持的文件

目录扫描支持 MP4、M4V、MOV、WebM、MKV、AVI、WMV、MPEG、MPG、MTS、M2TS、TS、OGV 和 3GP 等常见扩展名，扩展名不区分大小写。实际是否能播放还取决于浏览器和视频编码；MP4（H.264/AAC）和 WebM 通常兼容性较好。

## 使用方式

- 左侧递归列出当前目录及子目录中的视频；空目录自动隐藏，可点刷新按钮重新扫描。
- 桌面端侧栏使用固定宽度，可通过底部按钮收起或展开，并记住收起状态。
- 右上角可切换 Forest（青山）和 Ink Wash（水墨）主题，界面配色、标题字体和播放器控件同步切换；主题菜单会显示在播放器前方，文案随配置语言显示；刷新页面后保留主题选择，切换主题不会重建播放器。
- 点击视频后，在右侧同一个 ArtPlayer 播放器中切换，用户自行点击播放。
- 画面底部常驻进度、播放/暂停、音量、倍速与全屏控制。
- 触屏设备只有一个全屏按钮。横版视频会优先使用浏览器全屏并锁定横屏；不支持时，播放器和控件会在网页内横向显示，无需转动手机。竖版或方形视频不强制转横。退出全屏不会中断播放或重置进度。
- 切换视频会卸载前一个播放器；服务端以流方式响应浏览器的 Range 请求。
- 刷新页面会在当前本地服务运行期间恢复已选视频和播放位置，不会自动播放。状态保存在当前标签页的 `sessionStorage` 中，关闭标签页或停止并重新启动服务后会重置。
- 播放位置每 5 秒最多保存一次，暂停、拖动进度、离开页面及卸载播放器时补存；播放结束后重置为开头。切换到其他视频会从头开始，只记住当前选中视频的位置。
- 播放页的浏览器存储仅用于主题偏好、左侧栏收起状态、当前服务运行期间已选视频和播放位置。浏览器存储不可用时仍可正常使用，但无法记住状态。

默认监听 `0.0.0.0`，相当于 `video-open --lan`。只在可信网络使用：同一局域网内的设备可以访问所选目录的视频，失焦锁屏不是访问认证。如需仅本机访问，运行 `video-open --host 127.0.0.1`。

## 开发与验证

### 主题结构

样式由 Less 编译，组件通过 `var(--text)`、`var(--accent)`、`var(--panel)` 等语义化 CSS 变量取值。运行时切换 `<html data-theme="…">`，无需重新编译，也不影响播放进度。

```text
src/
  theme.js                        # 主题注册、偏好存储
  styles/
    index.less                    # 公共布局和组件样式
    components/theme-switcher.less
    themes/
      palette.less                # 公共语义变量生成器（Less mixin）
      forest.less                 # 青山主题
      ink.less                    # 水墨主题
```

新增风格时：

1. 参照 `forest.less` 新建 `styles/themes/<id>.less`，使用 `:root[data-theme='<id>']` 和 `.theme-palette(...)` 定义配色，按需覆写字体、渐变等变量，并添加对应的 `.theme-option[data-theme-option='<id>']` 预览色。
2. 在 `styles/index.less` 导入该文件。
3. 在 `src/theme.js` 的 `themes` 注册表添加 ID、名称和说明。

主题切换菜单自动读取注册表；无需修改页面和播放器组件。`npm test` 会校验每个主题是否提供完整变量。

### 构建与测试

```powershell
npm run build
npm test
npm pack --dry-run
```

开发 Vue 页面时，在两个终端分别启动本地 API 和 Vite：

```powershell
# 终端一：31221 端口提供 Express API
npm start -- --dir "D:\视频资料" --no-open --port 31221

# 终端二：启动 Vue 开发页面
npm run dev
```

Vite 会把 `/api` 请求代理到 `127.0.0.1:31221`。开发时可分别访问 `/` 和 `/admin/`，正式运行时由 `video-open` 提供构建后的两个页面和本地 API。

## 发布到 npm

确认登录的 npm 账户拥有 `@aksu` 发布权限，然后在源码仓库根目录运行：

```sh
npm pack --dry-run
npm publish --access public
```

打包会先构建前端；发布配置指向 npm 官方 registry。
