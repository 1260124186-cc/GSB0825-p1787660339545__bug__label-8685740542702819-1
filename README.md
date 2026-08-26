# Code Diff Master - 前端代码对比平台

## 1. How to Run

### 本地开发 (Local Development)

确保已安装 Node.js (v16+)。

```bash
# 1. 进入前端项目目录
cd frontend-admin

# 2. 安装依赖
npm install

# 3. 启动开发服务器
npm run dev
```
访问: `http://localhost:3000`

### 容器化部署 (Docker)

确保已安装 Docker 和 Docker Compose。

```bash
# 在项目根目录执行（会自动构建 frontend-admin 目录）
docker-compose up -d --build
```
访问: `http://localhost:8080`

---

## 2. Services

本项目包含以下主要服务组件：

- **Frontend Service**: 基于 Vite 构建的 SPA 应用。
  - **Core**: Monaco Editor (Diff Editor implementation).
  - **Framework**: Vanilla JS + Modern CSS3.
  - **Server**: Nginx (Production) / Vite Dev Server (Development).

---

## 3. 测试账号

本项目为纯前端工具，暂不涉及后端用户系统。若需模拟特定用户状态，可在 Console 中设置：

```javascript
// 模拟管理员视角
localStorage.setItem('user_role', 'admin');
```

*(注：当前版本主要展示核心 Diff 功能，无需登录即可使用)*

---

## 4. 题目内容

我需要使用js+html+css+monaco editor实现代码对比与合并功能，类似在vscode使用git提交代码时合并代码冲突的效果

**核心功能点：**
- **Monaco Editor 集成**：使用业界最强大的编辑器内核，支持语法高亮、智能感知。
- **Diff 视图切换**：支持“左右分屏 (Side-by-Side)”与“行内对比 (Inline)”模式的一键切换。
- **视觉分层设计**：
  - 采用卡片式布局 (`.toolbar-card`, `.editor-card`)，配合阴影与圆角，提升界面层次感。
  - 状态指示：红/绿圆点清晰标识“原始”与“变更”代码。
- **交互细节**：
  - Loading 状态：编辑器加载时的遮罩与 Spinner。
  - Toast 反馈：操作成功或状态变更时的即时提示。
  - 响应式布局：自适应不同屏幕宽度的栅格系统。

**工程化特性：**
- **Vite 构建**：极速的开发体验与优化的生产构建。
- **Docker 支持**：多阶段构建 (Multi-stage Build)，产出极致轻量的 Nginx 镜像，支持 ARM/X86 跨平台运行。
- **代码规范**：模块化 JS 结构，清晰的目录分层 (`src/assets`, `src/services` 等)。

---

## 目录结构

```
.
├── docker-compose.yml      # 容器编排配置
├── README.md               # 项目文档
├── frontend-admin/         # 前端应用目录
│   ├── Dockerfile          # 多阶段构建脚本（支持 ARM/X86）
│   ├── index.html          # 入口 HTML
│   ├── package.json        # 依赖管理
│   ├── vite.config.js      # Vite 构建配置
│   └── src/
│       ├── main.js         # 核心逻辑入口（Monaco Editor 集成）
│       └── style.css       # 全局样式与设计系统
```
