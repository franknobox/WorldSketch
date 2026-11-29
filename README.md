# WorldSketch

面向关卡与大世界规划的本地地图编辑工具。支持 2D / 3D 海拔雕刻、陆地轮廓、建筑、道路、水体、区域、动线、POI 和文字标注，使用米制坐标，工程保存为 `.topdown.json`。

前端使用原生 JavaScript、Canvas 和 Three.js；本地服务使用 Node.js、TypeScript、Fastify，负责工程落盘、版本备份及外部编辑同步。无需云端账号，地图数据保存在本机。

## 快速启动

推荐安装 Node.js 22 或更新版本后，双击 `启动工具.cmd`。首次启动会安装依赖、编译服务并打开浏览器，默认地址为 http://127.0.0.1:4317（端口被占用时尝试后续端口）。之后保持启动窗口运行即可。

也可以在工程目录使用命令行启动：

```sh
npm ci
npm run build
npm start
```

随后打开 [本地地图编辑器](http://127.0.0.1:4317)。首次安装依赖需要联网；服务仅监听本机。使用其他端口时，以启动输出的地址为准。

## 使用指引

地图编辑、操作键位、保存与同步、2D / 3D 地形及开发说明见 [使用指引](GUIDE.md)。

## 第三方许可

- Three.js 0.160.1：[许可](vendor/THREE-LICENSE.txt)。
- three-mesh-bvh 0.7.3：[许可](vendor/THREE-MESH-BVH-LICENSE.txt)。
- Lucide 图标：[许可](vendor/lucide/LICENSE)。

服务端依赖版本及来源记录在 `package-lock.json`，许可见相应依赖包。
