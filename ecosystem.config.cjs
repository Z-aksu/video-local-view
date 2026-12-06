const path = require("node:path")

module.exports = {
  apps: [{
    name: "video-open",
    script: path.join(__dirname, "bin/video-open.js"),
    cwd: "D:/macbit-store/本地视频",
    args: ["--no-open"],
  }],
}
