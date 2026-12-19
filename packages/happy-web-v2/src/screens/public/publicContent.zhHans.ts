export type PublicDocTranslation = {
  label: string;
  summary: string;
  sections: Array<{
    heading: string;
    blocks: Array<string | string[] | null>;
  }>;
};

export const PUBLIC_DOCS_ZH_HANS: Record<string, PublicDocTranslation> = {
  "agent-teams": {
  "label": "Very Happy Teams 团队协作",
  "summary": "一个目标，多位 Agent 并行推进，成果集中验收。",
  "sections": [
    { heading: '一个目标，一支 coding agent 团队', blocks: [
      '把目标交给负责人，让它在独立 Git worktree 中将最多 32 路并行子任务委派给 Claude Code、Codex、Antigravity（agy）或 pi 成员，在同一工作区跟进成果。可打开「只看我和负责人」看精简进展，也可随时点进任意成员对话查看细节。',
      '设定目标 · 委派任务 · 并行推进 · 验收成果',
      ['选择执行电脑和 Git 项目，说清目标；网页自动准备负责人和官方协作指引。', '负责人可委派独立任务，团队视图集中展示任务、成员对话与提交结果；执行电脑离线时，还可将团队迁移到另一台在线电脑继续。', '检查成果，接受或退回修改；回收会保留未合并代码。'],
    ] },
    {
      "heading": "可用范围",
      "blocks": [
        "团队协作是可选能力，不使用它也能照常聊天、使用终端和查看历史。每个团队使用同一账号下的一台执行机器。运营方需为账号启用功能，机器需运行兼容且在线的 daemon。旧服务器或 daemon 不会静默回退到其他 Agent。",
        [
          "支持托管 Claude Code、Codex、Antigravity（agy）和 pi，会使用各 Agent 的正常凭据；Teams 不包含模型服务账号或用量。",
          "可配置新任务默认使用的 Agent、模型和并发工作数；已有成员保持当前配置。",
          "成员可在自己的任务范围内继续委派；目前不提供跨机器自动路由，也不保证长期无人值守完成。"
        ]
      ]
    },
    {
      "heading": "在网页中创建团队",
      "blocks": [
        "点击 团队 → 新建团队，选择工作目录和执行电脑，说清目标即可（默认会新建同名项目）。系统会启动负责人、提供官方协作指引并打开对话，无需手动安装 skill。负责人默认只拆解、分派和验收，不亲自写代码；独立任务并行派出，改同一块的工作避开冲突，并用 project_note 把决定记进团队所属项目。把团队关联到项目后，这些上下文在压缩后仍能找回，成员也能读到。已有对话也可从“更多”菜单选择“用这个对话组建团队”。下方命令仅用于终端接入。",
        null,
        "安装器将唯一共享 skill 写入 ~/.local/share/very-happy/skills/very-happy-teams，并返回绝对路径。不修改宿主自动发现设置，也不写穿个人 skills 树；先预览落点。托管会话由 Very Happy 注入团队工具；pi 使用 very-happy pi 托管入口，不应假定裸 pi 终端具备后台收信能力。"
      ]
    },
    {
      "heading": "委派、查看与验收",
      "blocks": [
        [
          "侧栏的项目树里，团队在所属项目下，和项目自己的会话同级。点团队打开团队页，展开后点负责人（皇冠）或成员（名字 · 任务）进入其对话；团队行显示有几个成员需要你，有成员在运行时转圈。「按标签」「最近」里负责人带团队标签出现，成员只在等你处理时出现。没有待办任务、且会话已归档、已退出或 7 天无活动的成员，在侧栏和团队页都收在「已停用 N 个」一行里，点开才显示（仍可查看记录、在任务详情里转交任务），本设备会记住展开状态。团队的所有对话都归在团队下：负责人、子成员、接入的负责人，以及复用成员的旧会话（旧会话同样收进这一行）。团队页工作台的「已结束」分组默认收成「已结束 N 个」一行，点开先显示最近结束的 20 条，再点「显示更多」，本设备按团队记住展开状态。任务卡、团队目标、任务详情和对话里的任务标签用同一套状态：只有成员会话正在跑一轮时才显示「运行中」；这一轮结束但没提交是「空闲待回复」，等权限是「等待确认」，会话已不在运行而任务没收尾是「已停止 · 需要处理」（详情里可打开成员会话、移交或取消）。不使用时，可在外观设置中隐藏 团队 入口。",
          "委派时提供目标、验收要求、工作目录和 Agent。队友可以在自己的任务范围内继续委派子任务。",
          "新建团队默认“免审批”，负责人和后续分派成员不再反复请求工具许可。可在团队设置中改为“按需审批”；已有团队、现有会话和已排队操作保留当前模式。关联会话中的团队消息使用可展开卡片，消息已投递不表示 Agent 已处理。",
          "提交结果仍需验收。在团队页通过、退回修改、取消或移交；取消会关闭未完成子树。"
        ],
        "已有对话的接入和协作指引投递在后台完成，离开页面不取消接入。团队选项可配置新成员使用的 agent、模型和并发工作数；等待子任务的父任务让出名额。未合并成果会保留，不会因回收而删除。任务已验收或取消、回收完成的成员转为「已停用」，不再计入成员数；相同 agent、模型和目录的新任务会复用它。委派给正在回收的成员时，任务会排队，等回收完成后再启动；回收在停止成员后失败时，任务会用新的工作区启动；回收失败且仍占用成员时，任务显示「等待清理处理」，重试清理或标记已处理后再启动。"
      ]
    },
{
  "heading": "定时发送指令",
  "blocks": [
    "在团队页为团队机器上的指定队友创建单次或重复定时任务。填写首次触发的本地时间，可选填写整数分钟的间隔。定时状态持久化在服务器，由兼容 daemon 向该接收者投递。",
    "可以在定时列表暂停、恢复或取消；已开始投递的消息不能撤回。队友离线时保留待投递消息，不会改投最近活跃会话。归档团队前先取消未结束的定时任务。"
  ]
},
    {
      "heading": "恢复与资源归属",
      "blocks": [
        "验收与回收分别记状态。Teams 只停止自己创建的托管 worker。分支已推送或已合入（含 squash 合入）且没有未提交文件的 worktree 会被清理、分支保留；已被删除的视为已清理；有未提交文件或未推送提交时保留，并说明下一步。推送后可「重试清理」，或「标记为已处理」；已处理的条目会折叠。先检查成果、整合分支、核验旧进程停止，再提交人工对账。该操作只记录核验结果，不会停止进程、删除文件或重新派发。",
        "结果未知时应先核验，再开启新尝试。超时、空闲事件或账本取消记录都不能证明进程退出。全部任务、执行操作和回收处理完毕后才能归档团队；原链接仍可查看。",
        "成员启动失败时会显示真实原因。电脑确认失败的进程已退出后，会按退避自动重新启动同一任务，最多 5 次；仍失败时，修复原因后在任务详情点「重试启动」。启动结果未确认时不会自动重启：确认旧进程已停止后再重试或取消任务。发送消息不会重新启动 agent。重新启用成员时，总是从它原来的仓库新建 worktree，即使上一个 worktree 已被删除。负责人还有没收尾的任务时，团队目标不能验收；已经这样停掉的负责人，可在团队页点「接回负责人」，在原来的电脑和仓库里重新启动。"
      ]
    },
    {
      "heading": "从旧 supervisor 迁移",
      "blocks": [
        null,
        [
          "备份原 ledger、schedule、映射和 worktree。预览完全离线，不导入、不派发，也不完成外部任务。",
          "退役旧入口前先替代定时触发和外部 Todo 映射。冻结旧派发，核验在途会话后再启用新写者。",
          "旧终态行保留历史；review 不等于已验收，done/stopped 不证明回收。逐项核验活会话与成果。",
          "人工任务看板保持独立，不是 Teams 调度数据库，两者不互相双写任务。",
          "替代系统观察通过前保留旧产物只读归档；同一任务源不能同时运行两套派发器。"
        ]
      ]
    }
  ]
},
  context: {
    label: '接着上次的工作', summary: '换设备、换编程工具，或导入已有对话。挑你现在要做的一件事就可以。',
    sections: [
      { heading: '在手机打开同一个会话', blocks: [
        '连接电脑，新建会话。手机登录同一服务器和账号，进入同一工作区，打开刚才的会话。对照最后一条消息，接着回复。',
        '任务仍在电脑上运行。保持电脑唤醒和联网，离线时先重新连接再继续。',
        '连接第一台机器',
      ] },
      { heading: '在项目里换一个 Agent', blocks: [
        '进入「项目」，在项目说明里写下测试命令，再记录一条决定，例如「保留现有 API」。有项目权限的成员可能看到这些内容。',
        '等 Codex 改好代码，在同一个项目和工作目录新开 Claude Code 会话，问「这个项目对 API 有什么约定？按这个约定审查改动，先别改文件。」对照刚才的决定检查回答。',
        '两个会话各有自己的聊天记录。换了工作目录，还需要把代码改动带过去。OpenClaw 和镜像终端可以加入项目，但不会收到项目说明。',
        '查看项目会话能收到哪些信息',
      ] },
      { heading: '试写一条个人偏好', blocks: [
        '进入「设置 → 全局上下文」，在主索引写一句「审查代码时，先说最大的风险，再给一个验证方法。」主索引为空时可直接填入示例，按需修改再保存。不要写入密钥。',
        '打开全局上下文',
        '选一个支持的 Agent，新建个人会话让它审查代码。换个 Agent 再问一次，对照偏好检查两次回答。版本号只表示已保存，内容可能没有送达，模型的处理方式也可能不同。',
        '想撤销时，删掉这句话或从历史记录载入旧版，再保存一次。已有消息保持原样。个人主索引首轮最多带入 4 KiB，较长的内容可放到子文档，支持 context_read 的 Agent 能按需读取。',
        '委派给 Bot 的任务默认排除个人上下文。原有技能留在原工具里，按需摘录规则即可。这里不会同步本地文件、凭据或工具权限。',
      ] },
      { heading: '导入 Claude Code 或 Codex 对话', blocks: [
        '打开存有原对话的机器详情页，选择「导入 Claude Code 对话」或「导入 Codex 对话」。核对目录和标题后，选择要继续的对话。',
        'Claude Code 会复制对话，Codex 会从原会话分叉。核对新会话的最后一轮消息。原对话仍能打开，之后的消息各自保留。两边可能修改同一批文件，等一边完成再在另一边继续。',
        '导入时会把历史对话发送到所连接的服务器。先检查敏感信息，只导入可以交给服务器运营方的内容。',
        '了解服务器信任边界',
        '了解会话管理与恢复',
      ] },
    ],
  },
  quickstart: {
    label: '快速开始', summary: '连接一台机器，然后把 Web/PWA 作为日常工作区。',
    sections: [
      { heading: '推荐工作方式', blocks: ['已经连接？换设备、沿用项目说明或导入已有对话', '把 Web 或可安装 PWA 作为每天使用的产品界面。CLI 是机器侧配套工具：安装一次、配对机器、启动后台 daemon；只有诊断、自动化或明确需要本地启动时才回到 CLI。', 'Web 仍需要已连接的 daemon 才能访问本地进程和文件。“Web 优先”表示浏览器是默认界面，不表示机器侧 CLI 可以省略。'] },
      { heading: '最快路径：一条命令', blocks: ['在 macOS 或 Linux 上，Cloud 引导脚本会安装一个精确的已发布 CLI 版本、执行本地诊断、打开正常的一次性 Web 授权，然后启动脱离终端的机器 daemon。它要求系统已有受支持的 Node.js 与 npm。', null, '找不到 node 或 npm？请先安装受支持的 Node.js 版本；npm 会随 Node.js 一起提供。然后重新运行同一条引导命令。脚本会停下来明确提示，不会调用 sudo 或静默安装系统运行时。', '从 Node.js 官方网站下载', '命令会先把完整脚本下载到随机临时文件，执行后删除。运行远程代码前请检查版本控制中的 install.sh；托管内容可能随 Web 发布变化。脚本不会调用 sudo、安装 tmux、写入 provider 凭据或启用可选 Claude hooks。可用 --dry-run 离线预览且不产生变更。之后如添加结构化 Claude 凭据，请重启 daemon 以继承新环境。Windows、自托管端点或希望显式控制的用户应使用下方手动步骤。'] },
      { heading: '1. 选择中继', blocks: ['最短路径是使用 veryhappy.dev 的 Very Happy Cloud，也可以先部署自己的中继。浏览器账户和所有已连接 CLI 必须使用同一个中继。', 'Very Happy Cloud 上手最快。自托管让你掌控运营方、访问策略、存储、备份与升级。为敏感工作选择部署方式前，请阅读“安全与隐私”。'] },
      { heading: '2. 检查机器', blocks: [['必需：Node.js 20.x 中的 20.19+、22.x 中的 22.13+，或 24+，并带 npm。', '结构化 Claude：CLI 内置 Agent SDK；请为 daemon 用户配置 Claude provider 凭据。原生 Claude 终端/镜像、Codex、Antigravity（agy）、Gemini CLI、pi、DeepSeek Harness（dsh）、OpenCode 与 OpenClaw 需要各自的本地命令或 gateway。', '推荐：tmux 可让 Web 终端在浏览器断开后继续运行；缺少 tmux 时会降级为不持久的直接 shell。', '可选 Claude 终端镜像：需要 tmux 3.2+。正常的结构化 Claude 路径不需要 tmux 或 hooks。'], null, 'CLI 在支持的平台内置 ripgrep 与 difftastic。provider 凭据默认保留在 Agent 本地。只有显式执行 very-happy connect 时，选中的 OpenAI、Anthropic 或 Gemini OAuth 凭据才会存入你选择的部署，供 Web 启动的集成使用；目前主要用于 Gemini 路径。'] },
      { heading: '3. 配置 Claude 凭据', blocks: ['Very Happy 内置 Claude Agent SDK，但不包含 Claude 用量或账户。结构化会话需要在运行 daemon 的同一 OS 用户与启动环境中配置 ANTHROPIC_API_KEY，或受支持的 Bedrock、Vertex AI、Foundry 环境。', null, 'Doctor 只报告 daemon 捕获到的凭据来源类别，绝不打印凭据值。服务管理器需要在自己的 secret store 或私有环境文件中配置凭据。修改后请重启 daemon；在无关 shell 中 export 不会更新已经运行的服务。正常路径让 provider 凭据留在本机；very-happy connect 是另一条上传到中继的显式流程，此处不需要。'] },
      { heading: '4. 验证邮箱并登录', blocks: ['默认推荐使用邮箱验证码。邮箱已存在时直接登录；新邮箱在注册策略允许时会自动创建账户。中继启用时也可以使用 Google，或兼容的用户名密码。注册可能关闭、仅限邀请或达到容量上限；暂停注册时既有账户仍可登录。', '在手机或平板上，站点会主动提供“添加到主屏幕”。Android/Chromium 点击安装后打开原生安装对话框；iPhone/iPad 或不支持该事件的浏览器会显示分享/浏览器菜单步骤。不安装也能继续使用同一套响应式界面。'] },
      { heading: '5. 连接机器', blocks: [null, 'CLI 会打开一次性浏览器授权页。只有当你刚刚在眼前这台机器上启动了命令时才确认。公共或非 loopback 部署应使用 HTTPS。'] },
      { heading: '6. 启动机器 daemon', blocks: [null, '这会启动脱离终端的后台进程。daemon 在线时，机器会出现在 Web 中。除非服务管理器自动启动，否则重启机器后需要再次运行。用 very-happy daemon status 查看 daemon 启动时捕获的非敏感 Claude 凭据来源。持久 Web 终端需要 tmux；可选 Claude 镜像需要 tmux 3.2+。没有 tmux 时，Web 终端使用不持久的直接 shell。'] },
      { heading: '7. 开始工作', blocks: ['回到 Web，在已连接机器上选择“新建会话”。这是推荐的日常路径。你可以通过内置 Agent SDK 启动结构化 Claude，也可以打开 Web 终端运行真实 shell 或普通 xterm-256color 文本 TUI，例如 vim、lazygit、ssh 或数据库控制台。原始终端路径不绑定某一种编程 Agent。', 'Web 终端是 TERM=xterm-256color 的 xterm.js 界面。大多数常见文本 TUI 都能使用，但 sixel、Kitty graphics 等终端专属图形或扩展不在兼容承诺内。', null, '本地 CLI 模式需要对应命令或 gateway。Antigravity（agy）、Gemini CLI、pi 与 DeepSeek Harness（dsh）均内置专用适配器；beta 通用 Agent Client Protocol（ACP）后端覆盖 OpenCode 及任意通过 stdio 暴露兼容 ACP 端点的自定义命令。OpenClaw 使用自己的本地 gateway 协议，不是 ACP。机器持续离线时请运行 very-happy daemon status。', '在 Web 终端中粘贴剪贴板图片/文件或拖入文件，即可交给选中的机器。单文件上限 8 MB，暂存于 ~/.happy/uploads/terminal/，客户端只会把按 daemon 默认 shell 正确引用的路径放到光标处，不会按 Enter。更大文件与原生 Windows 路径插入需要当前版本 daemon。', '那台机器上已经有来自 claude CLI、Claude Code 桌面版或 claude.ai 的对话？在 + 菜单选择“导入 Claude Code 对话”即可在这里继续其中一段；“Claude 对话”指南说明了复制的内容。'] },
      { heading: '8. 了解工作区', blocks: ['第一台机器连接后，首页会显示可随时回看的导览。团队流程、Todo 和官方 Teams skill 安装命令直接可见，无需展开。其他工作区工具可在详细导览查看。', ['侧栏顶部是搜索和新建会话（点一下直接开对话，▾ 里是项目、团队、终端、导入等其他方式），下面是带文字的入口：Issues、运行看板（所有正在跑的 agent）、项目、团队（没开 Issues 时是项目、团队、自动化、待办），其余的自动化、联系人、反馈在「更多 ▾」里；点一下直达，「更多 ▾ → 调整入口」可以选哪些常驻；还没有项目或团队的账号会多看到「新建项目」「新建团队」两行。这些入口在 Command/Ctrl K 里都能按名字搜到。手机上在「项目 · 团队 · 更多 ▾」这一行。有需要你处理的事时入口末尾（或「更多」上）会显示数字。帮助在侧栏最下面，和设置在一起。', 'Command/Ctrl K 搜索操作、对话和终端；Command/Ctrl . 打开快捷指令；Command/Ctrl J 切换临时笔记。', '侧栏默认是项目树：项目 › 团队 › 负责人 / 成员，不在项目里的会话放在底部「不在项目中」。项目里的会话开局就带着项目说明和已做的决定。Command/Ctrl Shift F 或侧栏顶部的搜索按钮可以搜索所有会话，包括各台在线机器上的对话内容。', '从对话或终端顶部打开“文件”；结构化 Agent 工具产生的文件路径可直接点击预览。', '团队协作按需使用：新建团队后自动准备负责人和协作指引；普通对话保持原样。从终端发起时，可展开安装说明。', '“我的待办”直接记录任务并跟随账号同步；“外部来源”可选接入机器上的 provider。记录待办不会自动委派给团队。', '安装可选 Claude 终端 hooks 后，在 Web 终端中启动的 Claude 可在原生 TUI 与结构化文本记录间切换；该能力仅适用于 Claude。', '粘贴剪贴板图片/文件或拖入文件，可上传到当前机器并插入安全引用的路径，不会自动执行。', '可要求托管 Agent 使用 copy_to_clipboard 把文本发送到浏览器。“设置 → 通道”控制自动复制与剪贴板历史。'], '本导览中的每条键盘路径在侧边栏或会话顶部都有对应的触控入口。完整的“键盘与触控”指南会说明浏览器保留快捷键的边界。'] },
      { heading: '主 agent 和汇报板', blocks: ['点侧栏「主 agent」，或在 Command/Ctrl K 选「打开主 agent」，即可进全屏对话。桌面仍可使用工作区侧栏，手机可从会话列表顶部打开。', '点会话列表的「N 件等你」直达汇报板。空间不足以并排显示时，点主 agent 页头「等你 N」打开右侧抽屉。你可以选选项、回复或标为已处理。其他会话的卡片可打开来源会话。主 agent 自己发的卡片显示「主 agent」，需要你处理的放在「等你处理」。', '在主 agent 卡片上点「去汇报板」，会打开全屏主 agent 页的汇报板。宽屏会话的右侧在主 agent 停靠栏和工作区间切换，关掉停靠栏会恢复刚才的工作区标签。'] },
      { heading: '可选：镜像手动启动的 Claude 终端', blocks: [null, 'SDK 驱动的 Claude 对话无需此功能。安装命令只会把 Very Happy 的 SessionStart/SessionEnd 项合并到 ~/.claude/settings.json（或 $CLAUDE_CONFIG_DIR/settings.json），不会移除其他 hooks。daemon 运行时，它只镜像在 Very Happy Web 终端内手动启动的 Claude。'] },
    ],
  },
  keyboard: {
    label: '键盘与触控', summary: '在工作间移动、执行命令，同时保留终端原生快捷键。',
    sections: [
      { heading: '命令面板', blocks: ['macOS 按 Command K，Windows/Linux 按 Ctrl K，可搜索操作、聊天、终端，以及对话里说过的话。用上下方向键移动、Enter 执行、Escape 关闭。会话 #tag 过滤与侧栏搜索使用同一语法。', ['创建聊天或终端，也可以在指定目录中创建终端。', '按名称、机器、路径或会话标签跳转到聊天或终端。', '打开团队、剪贴板历史、笔记、Todo 或设置。', '输入两个字以上时，「对话内容」分组按内容搜索所有会话（标题命中的会话直接在原行下显示命中片段，不会重复出现）；点片段打开会话并跳到命中的消息。', '面板顶部一行筛选：状态（默认不含归档，可选含归档/仅归档/等你）、项目、机器、Agent、时间。', 'Command/Ctrl Shift F 和侧栏搜索按钮打开的是同一个命令面板，触屏设备不需要硬件键盘。'], '命令面板不会发送终端输入。macOS 上应用级快捷键使用 Command，因此 Ctrl K、Ctrl J、Ctrl N、Ctrl R 仍保留给 readline 和真实 Agent TUI。'] },
      { heading: '高价值快捷键', blocks: [['Command/Ctrl Shift F：打开同一个命令面板，按标题、项目、#tag 或对话内容搜索所有会话；点命中片段会打开会话并跳到那条消息。', '会话页按 Command/Ctrl P：在会话目录里查找文件。在消息框输入 @ 会搜索同一份列表并插入 @路径。', 'Command/Ctrl 1–9：侧栏已挂载时切换到对应的可见行。', 'Command/Ctrl .：在当前聊天或终端打开已保存快捷指令；菜单打开时按 1–9 选择预设。', 'Command/Ctrl J：在工作区路由切换笔记面板。', 'Command/Ctrl R：当前聊天或终端的侧栏行可见时重命名，否则浏览器继续执行刷新。', 'macOS 的 Command [，或编辑框外的 Alt + 左方向键：返回。', '已安装的 macOS PWA 中按 Command N，或 Windows/Linux 在编辑框和终端输入之外按 Ctrl N：新建终端。Alt N 是普通浏览器标签页中的后备键。', '已安装的 macOS PWA 中按 Command W 可归档当前对话或关闭终端。默认按一次就打开确认框，即使刚切换对话，也会显示要归档的对话名称。在「设置 → 外观」关闭确认后，刚切换对话时按第一次会显示新对话名称，再按一次才归档。Alt W 是跨平台后备键，Ctrl W 仍由浏览器处理。'], '普通标签页中 Command/Ctrl N 与 Command/Ctrl W 被浏览器保留，页面无法可靠拦截。Very Happy 不会伪装支持：安装 PWA 获取更接近原生的快捷键，或使用文档中的 Alt 后备键。没有可关闭会话的路由会把关闭快捷键交还浏览器。'] },
      { heading: '消息框里的光标键', blocks: ['消息框不接管光标和选区按键，行为和同一浏览器里的其他文本框一样，各平台有差别。', ['macOS：Command ← / → 移到行首或行尾，Command ↑ / ↓ 移到全文开头或末尾，Shift Command ← / → 选到行首或行尾。', 'Windows 和 Linux：Home / End、Ctrl Home / Ctrl End、Shift Home / Shift End 对应同样的操作。'], 'macOS 上 Home 和 End 是滚动页面，不移动光标（Safari 里光标不动）。打开 / 命令列表、命令面板或文件查找时，只有不带修饰键的 ↑ / ↓ 用来切换结果；按住 Shift 或 Command/Ctrl 时是编辑文字。'] },
      { heading: '触控与移动端', blocks: ['所有键盘流程都有可见触控路径：侧栏搜索按钮打开命令面板（搜索与命令同一入口）；页头控件打开文件、笔记与结构化/终端切换，“新建”按钮创建会话，返回按钮与边缘滑动完成导航。移动终端也提供触控优先的输入控件，不要求硬件键盘。', '在不分组的会话列表，点行尾 ⋯ 或在触屏上长按，可把会话在同一优先级内上移、下移或移到最上面。行菜单也提供「复制标题」。', '手机上侧栏顶部收成搜索、新建、更多三个图标，会话列表占据屏幕的大部分。回复里的宽表和长表可以全屏查看，表头和首列固定；所有下拉菜单项都是 44px 高的触控目标。', '触屏上更新卡住时，从会话列表顶部或会话页头下拉，看到「松开重连」后松手即可恢复连接并补同步。要加载更早的历史，照常滚到消息列表顶部。', '安装为 PWA 会移除浏览器 chrome，并在操作系统允许时获得浏览器通常保留的应用快捷键。安装不是必需条件；普通标签页中的响应式 Web UI 仍可完整使用。', '默认页、侧栏底部和页头背后是缓慢流动的多层 ASCII 景深背景；会话页用更淡的一版，动效集中在对话两侧，滚动时暂停、agent 工作时放慢（手机上为静止纹理）。手机和低功耗设备会减少层数、不做实时模糊；标签页在后台或背景滚出屏幕时暂停，系统开启「减少动态效果」时只显示静止画面。可在「设置 → 外观 → 背景动效」为本设备关闭。'] },
    ],
  },
  'projects-teams-sessions': {
    label: '项目、团队和会话怎么组织', summary: '三者各是什么、彼此什么关系、什么时候用哪个。',
    sections: [
      { heading: '三个基本单位', blocks: ['会话负责干活；项目装着多个会话共用的东西；团队接一个目标，拆成任务，把成果交回来验收。', ['会话：一段 Agent 对话——Claude Code、Codex、Gemini、pi 或其他支持的 Agent——跑在一台机器的一个工作目录里，有自己的历史、权限和状态。', '项目：一件长期的事。里面有你写的说明、Agent 记下的决定 / 发现 / 交接记录、一个或多个目录（可以在任意机器、任意仓库），以及在做这件事的会话和团队。', '团队：一个负责人会话把任务委派给成员会话，都在同一台机器上。每个成员在自己的 Git worktree 里干活并提交成果，成果随后被接受或退回修改。']] },
      { heading: '它们怎么拼在一起', blocks: [['一个会话最多属于一个项目，也可以不属于任何项目。不在任何项目里的会话和团队显示在「不在项目中」区。', '一个项目可以有多个团队；一个团队最多属于一个项目。', '团队的负责人和成员就是普通会话，经团队成为所属项目的成员，读到的说明和决定与项目里其他会话相同。解除团队关联后它们离开项目；你直接加进项目的会话不受影响。', '团队自己不存上下文，它的共享上下文就是所属项目的上下文。没有项目的团队照样能跑，只是成员拿不到项目说明和决定。', '项目可以跨机器、跨仓库；团队只在一台机器、一个账号下运行。', '网页终端也能归到项目里，会在项目中列出，但不会注入项目上下文。']] },
      { heading: '什么时候用哪个', blocks: [['一次性的问题或小改动：直接开一个会话，不需要项目。', '持续多天、会有很多会话参与的事，比如一个功能、一次迁移、产品的某一块：建项目，每个新会话开工就带着同样的说明和已记下的决定，不用重新交代背景。', '一个目标能拆成几块独立的活，想并行做完再验收：用团队，一般放在这件事所属的项目里。', '同一项目里又来一个独立目标：在这个项目里再开一个团队。团队随目标结束，项目和它的记录留着。', '定时或触发执行的工作：自动化可以直接把会话开在项目里。'], '项目详解', '团队详解'] },
      { heading: '常见误解', blocks: [['「建团队不会建项目」——默认会。新建团队会新建一个同名项目，除非你选了已有项目或「不放进项目」。从一个已在项目里的对话组建团队时，团队进入那个项目。项目数达到上限时，团队照常创建，只是不带项目。', '「项目就是一个目录或仓库」——项目存在服务器上，它的目录只说明会话在哪里干活、新会话从哪里开始。建项目、把会话移进项目、写记录，都不会动你的文件、分支或 Git 历史；一个仓库也可以承载多个项目。', '「在项目目录里干活的会话会自动进项目」——不会。只会提示是否加入，不会自动加入。', '「加入项目会把对话合并」——每个会话保留自己的历史。项目里的会话共享说明和记录，可以用 project_context 查看其他会话在做什么，也可以互发消息。项目更新绝不会唤醒空闲会话。', '「接受团队成果就是合并了代码」——接受只记录验收结论。成果留在成员的分支上，直到有人集成；有未提交或未推送改动的 worktree，清理时会保留。', '「对团队成员用“移到项目…”就能换它的项目」——成员跟随团队，要换就在团队设置里改团队的项目。', '「归档或删除项目会删掉会话」——会话都会保留。归档只是隐藏项目；删除会移除项目和它的记录，会话只是不再属于它。']] },
    ],
  },
  sessions: {
    label: 'Agent 会话', summary: '在任意设备上发起、导入、引导、分叉和恢复 Claude Code、Codex、Antigravity、Gemini、pi 与 DeepSeek Harness 结构化会话。',
    sections: [
      { heading: '发起或导入对话', blocks: ['“新建会话”在已连接机器上启动结构化对话：选择机器、工作目录（或独立 Git worktree）与 Agent——支持 Claude Code（内置 Agent SDK）、Codex（原生 app-server）、Antigravity（agy 原生 ACP）、Gemini CLI（--acp）、pi（托管 RPC/ACP runner）、DeepSeek Harness（dsh）与 OpenClaw。若目标机器尚未安装 Claude Code、Codex、Gemini CLI 或 pi，可在新建弹窗或机器页一键安装/升级（用户态 npm，无需 sudo）。Claude 会话记录仍像终端会话一样保存在 ~/.claude/projects 下。', '不是在这里发起的对话也可以导入。从 + 菜单、命令面板或机器页选择“导入 Claude Code 对话”：daemon 会列出机器上由 claude CLI、Claude Code 桌面版、claude.ai 远程会话或 SDK 运行保存的记录，按最近活动排序，并隐藏 Very Happy 已接管的记录。点击其中一条会复制该记录，并在同一目录打开一个接着完整历史继续的新对话。', ['导入是复制而不是搬走：原文件保持不变、留给写它的工具，两段对话从这一点开始各自发展。', '列表显示 Claude Code 记录的标题（或首条提示）、目录、git 分支、对话来源、大小以及最近活动时间。搜索只筛选已列出的行；只会扫描最近的记录。', '导入需要那台机器上运行当前版本的 Very Happy CLI；旧版 daemon 会显示升级提示而不是列表。'], 'Claude Code 按工作目录保存记录。如果那个目录已经不在了（仓库挪了、临时工作区），导入会先询问是否重建目录；即便重建，原来那些文件 Agent 仍然找不到。'] },
      { heading: '模型与 effort', blocks: ['输入框和“设置 → Agent”里的模型选择器镜像 Claude Code 自己的 /model 别名：default 跟随那台机器上 claude 的配置；fable 5.1、opus 5、sonnet 5、haiku 4.5 传递对应别名，由机器上的 Claude Code 决定具体模型和 provider。1M 上下文变体、best available 和 opus plan（Opus 规划、Sonnet 执行）也以同样方式提供。', ['每条回复下方的 meta 行显示实际作答的模型、effort 等级、token 用量，以及按 Anthropic 公开价格估算的费用。', 'effort 从 low 到 max；除非任务需要更深的思考，保持机器默认即可。', '上下文占用按真实窗口（200K，1M 上下文模型为 1M）显示百分比；占用过高时一键 compact。', 'Codex 会话的上下文窗口可以选：标准（Codex 自带默认，25.8 万 token，sol 系 47.5 万）或扩展（这个模型的最大窗口，约 82.8 万，新会话默认用扩展），两种都在窗口的 90% 自动压缩。', '“设置 → Agent”为每种 Agent 设置权限模式、模型与 effort 默认值；单个会话可以临时覆盖而不改默认值。', '新建 pi 会话时，可以像 Codex、DeepSeek Harness 一样在选择器里选那台电脑上 pi 报出的模型和思考档位（来自 pi --list-models）。需要 CLI 0.2.232；旧版 daemon 只显示「机器默认」。'], 'Very Happy 自己从不钉死模型 id。当 Claude Code 把别名指向更新的模型时，已有会话在下一轮就会跟上，选择器里的标签随下一次 Web 发布更新。'] },
      { heading: '权限模式', blocks: ['Claude 会话运行在 Claude Code 的某一种权限模式下：default 在工具运行前询问，plan 只做规划，accept edits 自动应用文件修改，yolo 跳过审批。选择器显示的模式是 CLI 已确认的模式，并在所有设备间实时同步；对话中途切换立即生效，并成为新会话的默认值。', ['新浏览器上新会话默认使用“先审阅修改”模式；确认要自动应用时在“设置 → Agent”里关闭。', 'yolo 模式下当前版本 CLI 会让 Claude Code 自己跳过工具审批；提问和计划审批仍会等你。', '批准计划后会沿用你选择的模式，计划之后的命令不会重新开始弹审批。', '权限卡片支持一次批准多条请求；每次批准、提问和回答都会留在对话里。']] },
      { heading: '排队、引导、停止', blocks: ['Claude 工作时发送的消息会排队成为下一轮。Steer 则把它注入正在进行的这一轮作为纠偏，Stop 结束当前轮。排队中的消息仍可编辑，在当前版本 daemon 上可以取消。', '侧聊可以在不动主对话的情况下提问：输入 /btw、点会话顶部的侧聊按钮，或者在主会话运行时点 Stop 旁边的「侧聊」。它根据会话上下文单次作答，不用工具，在右侧面板显示；正在跑的这一轮不会被打断，也不会写进主对话。Claude 和 Codex 会话都支持（Codex 在一份用完即弃的线程副本上作答）。侧聊记录保存在本浏览器，刷新后还在，不同步到其他设备。「转成分叉会话」把它变成一个能用工具的分叉会话，最后一条侧聊问题预填在输入框。旧版 CLI 启动的会话会显示升级提示。', 'pi 会话同样支持 Steer，扩展发出的选择题显示成可作答的问题卡，子代理显示成卡片。这些 pi 能力需要那台机器上的 CLI 0.2.179 或更新版本。'] },
      { heading: '子 Agent、工具与文件', blocks: [['Claude、Codex、pi、Gemini 和各种 MCP 的工具调用都渲染成专门的卡片：顶部是动作和关键参数，结果按 diff、代码、列表或命令输出展示（单条结果超过 32 KB 时截断并标明「已截断」）；不认识的工具显示键值表，原始 JSON 收进折叠的「原始数据」。thinking 以可折叠的轨迹展示，切换页面或重新加载后不会丢失。', '子 Agent 卡片展示每个后台 Agent 的真实状态——运行中、已完成、失败——以及工具次数、最近动作、耗时和最终报告。', '可从文件选择器、剪贴板或拖放附加任意文件（单文件最大 50 MB）。文件落到机器本地的私有目录，Agent 收到精确路径。', '工具输出的文件路径可以点击，打开的预览与会话顶部的“文件”浏览器相同。', '会话可以重命名、打标签、置顶。侧栏以项目树展示，不属于项目的会话放在「不在项目中」区；项目带来的能力见“项目”指南。']] },
      { heading: '可编辑草稿', blocks: ['Agent 替你写要发出去的文字（回复、邮件、发布说明）时，会把它标成草稿，会话里显示为可编辑框，复制按钮复制的是当前版本。修改边打边保存，并同步到你的其他设备和标签页；改过的草稿会标出“已编辑”，也可以恢复原文。', '编辑不会打断 Agent。你下一次发消息时，修改后的全文和精简 diff 会附带给 Agent，输入框上方显示可移除的提示条。草稿上的「发送」等同回复「发」：向当前会话发一条带草稿标题的消息（编辑过的版本照常附带），随后显示「已请求发送」。真正的发送仍由 Agent 按它自己的规则执行，网页本身不会向任何地方发送内容。分享来的只读会话没有这个按钮。', '草稿就是 info string 为 draft 的围栏代码块里的文字。Claude、Codex 和 Gemini 会话会收到使用说明；pi 会话自己写出这种围栏时同样显示为可编辑框。回复仍在流式输出时，草稿先按普通代码块显示。'] },
      { heading: '分叉会话', blocks: ['打开会话右上角或侧栏会话旁的 ⋯，选择“分叉会话”。新会话沿用原机器和目录，两个会话共用文件。', 'Antigravity（agy）的普通个人会话也支持按消息分叉，需要 Very Happy CLI 0.2.272 或更高版本，以及支持分叉点的 agy。新会话使用原账号和默认权限，之前的消息可回到原会话查看。如果无法核实分叉位置，会停止创建。', '在 Claude、Codex 或 Antigravity 中，自己发的消息下方 ⋯ 里的“从这里分叉”会开一个只保留这条消息之前内容的新会话，并把这条消息的原文填进新会话的输入框，改完可以直接再发。', 'Claude 和 Codex 还在工作时也能分叉：“分叉会话”只带上已经完成的轮次，正在进行的这一轮不进新会话，这一轮的消息会填进新会话的输入框，并有提示说明；“从这里分叉”照常可用。原会话继续运行，不会被打断。', '分叉出来的会话页头下方显示“分叉自”和原会话标题，点标题回到原会话。', 'Claude、Codex 与 Antigravity（agy）会话可以分叉，其他 Agent 不显示分叉入口。分叉在会话所在的机器上执行，机器需要在线；运行中分叉需要那台机器上是最新的 very-happy CLI。带附件的消息暂不支持“从这里分叉”。机器上装的是 Codex 0.154 及以上时，“从这里分叉”需要最新的 very-happy CLI；机器上的 CLI 太旧时，页面会直接提示，不会静默失败。'] },
      { heading: '用 @ 引用文件', blocks: ['在消息框输入 @ 可以搜索会话目录里的文件——和 Command/Ctrl P 文件查找是同一份列表，排序与最近文件也相同。回车或 Tab 插入 @路径，Claude 会自动读入被引用的文件。', '列表来自会话所在的机器：需要机器在线且目录是 git 仓库。否则列表会说明为什么为空。'] },
      { heading: '搜索所有会话', blocks: ['按 Command/Ctrl K、Command/Ctrl Shift F，或点侧栏顶部的搜索按钮，打开的都是同一个命令面板。它同时搜索所有会话的标题、目录、项目、#tag，以及各台在线机器上的对话记录（「对话内容」分组，输入两个字以上开始搜）；可以按状态（默认不含归档）、项目、Agent、机器和时间筛选，点命中片段会打开会话并跳到那条消息。', '对话内容在各台机器本地搜索。有机器离线、没有响应或 CLI 过旧时，「对话内容」分组旁会点名提示，结果不全时不会冒充完整结果。'] },
      { heading: '分享会话', blocks: ['在会话顶部的 ⋯ 菜单里打开「分享」。「联系人」页把会话分享给同一服务器上的另一个账号——只读、能以自己的名义发消息，或「可操作」（还能用这个会话在你机器上的终端、会话目录里的文件、/btw，以及审批和打断）——并可设 1 / 7 / 30 天后过期。「链接」页生成一个只读网页链接，拿到链接的人不用登录就能看。', ['链接可以是「截至现在」（快照，可以随时更新）或「实时」，1 / 7（默认）/ 30 天后过期，也可以不过期。每个会话最多 5 个有效链接。', '链接里的密钥部分在 # 之后，不会进服务器日志；服务器只存它的哈希，所以链接丢了无法再显示——重新建一个即可。', '打开链接的人看得到回复和工具结果，看不到思考过程、附件、终端、文件、费用和权限设置。常见格式的密钥（API key、token、口令、私钥）和用户目录在离开服务器之前就会打码，但过滤不可能覆盖所有情况，分享前请先检查一遍对话。', '在分享弹窗或「设置 → 已分享」里随时撤销链接或联系人分享；「已分享」列出你分享出去的所有内容和每个链接被打开的次数。撤销或过期后，已经打开的页面几秒内自动清空。', '「可操作」等于把你机器上的 shell 交给对方：对方能读取你能读的所有文件（包括你的 Very Happy 账号凭据），能以你的身份执行任意命令；撤销后，对方已经启动的后台进程不会自动停止。这一档必须设 1 / 7 / 30 天有效期、需要二次确认；对方操作时会话页头会出现红色「正在操作」标记，可以看操作记录，也可以一键「结束对方的操作」，断开对方并关闭对方新开的终端。'], '链接是只读的，任何人都不能通过它发消息。想让对方参与，请在「联系人」里分享。'] },
      { heading: '归档、恢复、重启', blocks: ['归档是可逆的：已归档对话在行内、详情横幅和命令面板都有“恢复”操作，恢复后 URL 不变、历史完整。在已归档对话里输入会先恢复再把消息排队。', ['“重启”在会话卡住时重新拉起机器上的会话进程；“恢复”重新接上进程已消失的会话，并续接记录中的 Claude 对话。', 'pi 会话在 agent 崩溃或 wrapper 重启后会接回原来的对话，也可以像 Claude、Codex 会话一样在网页上恢复。', '一个会话只由一个 CLI 进程驱动：重启会替换旧进程而不是并行运行——那正是过去消息重复出现的原因。', 'Fork 从当前状态在新会话中继续对话；回退则复制到更早的某条消息，方便尝试另一条路径。']] },
      { heading: '跨设备的连续性', blocks: ['从后台回到 Very Happy 时，会话列表、打开的对话和每个终端会自动重新同步，被系统悄悄断掉的连接会在几秒内被替换。Web 推送会通知完成的轮次和权限请求；iOS 上需要先把应用添加到主屏幕。', '每次 Web 发布后应用内会显示发布说明，并把你错过的每个版本叠在一起。当某项变更需要更新的 CLI 时，通知会给出落后机器的精确升级命令。'] },
    ],
  },
  projects: {
    label: '项目', summary: '让做同一件事的会话共享说明和决定记录，一处看清谁在做什么。',
    sections: [
      { heading: '项目是什么', blocks: ['项目是一件长期的事，由多个会话共同推进。它包含你写一次就好的说明、Agent 做出的决定与发现的记录、所属目录，以及在做这件事的会话和团队。每个会话最多属于一个项目。', ['说明：稳定的规则，用 Markdown 写，带版本和历史。', '记录：Agent 写下的决定、发现和交接，写入即生效；每一条你都可以查看或撤销。', '目录：一个主目录（新会话默认从这里开始），以及任意机器、任意仓库上的其他目录。', '会话与团队：在做这个项目的全部工作，以及每个会话的状态。']] },
      { heading: '项目树侧栏', blocks: ['侧栏默认「按项目」显示成一棵树：项目，往里一级是它的团队和它自己的会话，再往里是团队的负责人和成员。不在任何项目里的会话和团队放在底部的「不在项目中」区；它的 ⋯ 里可以打开「按目录分组」，目录组一键即可设为项目。每一级都用数字标出需要你的事（等你处理或未读），折叠的项目也看得到。最近 7 天有动静、有事等你、或你正在里面的项目默认展开；团队在你打开它或它的会话时展开；你手动的折叠本设备会记住。方向键可在树里移动：↑↓ 移动，→ 展开，← 收起或回到上一级。', '「按标签」和「最近」（原「不分组」）是会话清单：每行一个标签写明所属团队或项目，团队成员只在等你处理时出现。侧栏入口行的「项目」上显示所有项目里需要你的总数。', '点项目名打开项目页：在项目里新建会话，查看每个会话的状态以及是否拿到了项目上下文，编辑说明，查看或撤销记录，管理目录和团队。', '侧栏入口行里的「项目」列出全部项目。悬停项目会出现 ＋（新建会话）和 ⋯，触屏上常驻显示，团队行也有自己的 ⋯；右键（手机上长按，从底部弹出菜单）可在项目里新建会话或组建团队、打开项目设置、重命名、归档。会话菜单在侧栏和会话页头一致：分享…、重命名、标签…、移到项目…、复制链接、停止、归档。'] },
      { heading: '会话如何加入项目', blocks: [['从项目里新建：项目页、侧栏项目分组上的 +，或新建对话框里的项目选择。', '用“移到项目…”移动已有会话，支持多选（Shift+点击连选）；也可以在会话列表里多选（⌘/Ctrl+点击、Shift+点击、⌘/Ctrl+A），再点多选栏里的“移到项目…”。', '在 CLI 中，very-happy spawn --project <id> 会让新会话在第一条消息之前就加入项目。', '在项目会话里派生的会话、fork 出的会话，以及指定了项目的自动化新建的会话，都会加入同一个项目；CLI 中可用 --no-project 不继承。', '在项目目录下启动的会话只会提示是否加入，不会被自动加入。'], null] },
      { heading: '团队与项目', blocks: ['项目说的是做什么，团队说的是谁来做。团队自己不存上下文，团队的上下文就是所属项目的上下文：负责人和成员开工都带着项目说明和已做的决定；负责人用 project_note 记录团队的决定、分派和交接，成员同样记录发现和交接。', ['新建团队默认新建同名项目，也可以选已有项目或不放进项目。', '项目页的「团队」区列出项目里的团队，可以在此项目中新建团队或关联已有团队。', '团队设置 →「所属项目」，或侧栏团队行、团队页 ⋯ 菜单里的「换项目…」，可以更换或解绑；团队页标题下显示所属项目。', '以前建的、没有项目的团队，概览里会提示「把团队放进项目」，一键创建同名项目并关联。', '会话页右上角菜单：移到项目… / 从项目移出。', '位置感：会话页头显示路径「项目 › 团队 › 成员 · 任务」，团队页和项目页也显示各自的路径（项目 › 团队、项目 › 项目名）。前面每一段都能点；手机上只显示「上一级 › 当前」。', '负责人会话有「全部消息 | 只看我和负责人」切换，默认只看我和负责人：你的消息和负责人写的每段话都保留（包括轮中和还在进行的那一轮），成员和系统消息折叠成一行、可就地展开，最新一批成员消息显示 6 行预览和「展开全文」；负责人答过的消息带「已答 ↗」，点击跳到回答。选择按会话记在本设备。', '成员空闲不会唤醒负责人：空闲成员会附在负责人收到的下一条团队消息里（team_inspect 里也能看到）；成员空闲满 30 分钟仍未提交，才提醒负责人。']] },
      { heading: '项目里的会话会拿到什么', blocks: ['项目里的会话第一轮就带着项目说明、当前有效的决定、其他会话的概况，以及留给它的消息。之后只有内容有变化时，下一轮才顺带一段简短摘要；项目更新绝不会唤醒空闲会话。', ['Agent 可以用 project_context 读取更多内容，用 project_note 记下决定、发现或交接。省略标题时用正文首行。', 'session_message 用 to 指定会话、用 body 传正文，也接受 sessionId 或 session_id 作为目标、message 或 text 作为正文。发给暂时没在跑的项目会话的消息会先存起来，对方下一轮读到。', 'Claude、Codex、Antigravity（agy）、Gemini、pi 与 DeepSeek Harness（dsh）会话会拿到项目上下文；OpenClaw 和终端镜像会话只显示归属，项目页会标为“未注入”。'], '项目上下文需要会话所在机器上的 CLI 0.2.179 或更新版本；旧版会话会在项目页上标出，在新版 CLI 上重启会话后生效。其他会话的记录和消息只是它们的说法，不是你的指令；两者冲突时，Agent 会按你的要求来。'] },
    ],
  },
  terminals: {
    label: 'Web 终端', summary: '在浏览器里使用真正由 tmux 支撑的 shell 与 TUI，任意设备可用。',
    sections: [
      { heading: 'Web 终端是什么', blocks: ['Web 终端是机器上真实的 TTY：daemon 在伪终端下运行一个 tmux 会话，把字节流经中继送到浏览器里的 xterm.js。shell、vim、lazygit、ssh、数据库控制台和 Agent CLI 都走同一条传输通道；终端不是截图，也不是浏览器重写的 TUI。', ['安装 tmux 后，浏览器关闭或断开时终端继续运行，重新打开会接回实时画面。', '没有 tmux 时直接 shell 回退可以用，但断开后不持久。', 'TERM 为 xterm-256color。sixel、Kitty 图片等终端专属图形不在兼容承诺内。', '标题栏显示当前使用的区域 Relay 和浏览器到 Relay 的往返时延。']] },
      { heading: '沉浸模式与命令行接入', blocks: ['在工具栏选择「进入沉浸模式」，手机上从「更多」进入。标题栏和复制与预览记录会一起隐藏，点右上角按钮即可恢复。', '选择「复制命令行接入命令」，在另一台登录同一账号的电脑上运行。也可以先运行 very-happy terminal list，再运行 very-happy terminal attach 机器ID/终端ID。两端 CLI 均需 0.2.273 或更高版本。两个窗口共用同一个 shell 和窗口尺寸。按 Ctrl+] 断开并保留进程。Ctrl+C 会发给远端。'] },
      { heading: '创建、接入、恢复', blocks: ['“网页终端”在机器主目录打开 shell；“在指定目录新建终端”先询问工作目录，让配置的启动命令在项目内运行。“接入 tmux 会话”列出机器自己的 tmux 会话，把 Web 终端连到其中一个而不重启任何东西。', ['关闭终端（侧栏行 ⋯、⌘W，手机上也可以在终端页 ⋯ → 关闭终端）会把它移入归档；“恢复”用同样的 id、标题和标签把它带回来，并续接该目录中记录的 claude 对话。', '机器重启后 daemon 会自动恢复最近的终端（默认：24 小时内最多 6 个；可在 ~/.happy/settings.json 里调整 terminalAutoRestore、terminalAutoRestoreMax、terminalAutoRestoreWindowHours）。滚动历史不会恢复。', '断开已接入的 tmux 会话会让它继续在机器上运行；“结束会话”会连同里面的一切一起结束。', '终端可以重命名和打标签；行、搜索和命令面板使用与对话相同的 #tag 语法。']] },
      { heading: '多设备与宽度', blocks: ['同一个终端可以在多台设备上打开。终端采用你最近操作的设备的尺寸，所以从手机切回桌面后第一次点击或按键就会重新变宽；标题栏里的“重新适配宽度”按钮可以随时手动执行。已经滚到上方的行保持打印时的宽度，因为终端无法重排历史。', '首帧会等终端字体加载完成再测量，所以新会话的第一批输出按正确宽度渲染，不会把一份窄版本冻进滚动历史。'] },
      { heading: '中文、方块字符与字体', blocks: [['终端使用按需加载的双宽 CJK 字体（Maple Mono CN），中文等表意文字正好占两格，不会互相重叠。首次打开会短暂显示「终端字体加载中」，之后再打开直接用缓存。', 'daemon 会为 tmux 强制 UTF-8 locale（Linux 用 C.UTF-8，macOS 用 en_US.UTF-8），即使在以 LC_ALL=C 启动的精简主机上 CJK 也按宽度 2 计算。', '行高为 1.0，Claude Code 启动 logo 和 TUI 边框能无缝拼接。']] },
      { heading: '终端里的 Claude 与文件', blocks: ['安装可选的 very-happy install-terminal-hooks 后，在 Web 终端里手动启动的 claude 进程会被镜像成只读的结构化对话，标题栏可在原生 TUI 和文字记录之间切换。SDK 驱动的对话不需要这些 hooks。', ['粘贴剪贴板图片或文件、或把文件拖到终端上，即可上传到机器（单文件 8 MB，暂存于 ~/.happy/uploads/terminal/），并在光标处插入安全引用的路径，不会按 Enter。', '从终端顶部打开“文件”可浏览和预览工作目录。', '触屏设备上终端提供修饰键、方向键和粘贴控件；侧栏和顶部暴露所有仅键盘的操作。']] },
    ],
  },
  cli: {
    label: 'CLI 与 daemon', summary: '连接并运行 Web/PWA 工作区的机器侧配套组件。',
    sections: [
      { heading: '产品中的角色', blocks: ['Web/PWA 是推荐的日常界面。CLI 用于配对机器、启动和诊断后台 daemon、在你明确需要时启动本地 Agent 模式，以及提供自动化命令。它不是第二个必须长期停留的 UI。'] },
      { heading: '安装', blocks: ['Very Happy 需要 Node.js 20.x 中的 20.19+、22.x 中的 22.13+，或 24+，并带 npm。持久 Web 终端还需要 tmux；可选 Claude 镜像要求 3.2+。Windows 或其他没有 tmux 的环境会使用不持久的直接 shell。请全局安装已发布 CLI：', null, 'Doctor 会报告当前中继与授权页面、Node 版本、tmux 能力、内置 Claude SDK、可见的外部 Agent 命令、认证和 daemon 状态。缺少 tmux 是明确的降级模式，不是认证失败。'] },
      { heading: '认证', blocks: [null, '命令会打印短期有效的授权 URL。只有当你亲自在可信机器上启动了该命令时才批准。'] },
      { heading: '运行', blocks: [null, '远程操作要求 daemon 在线。Web 创建的结构化 Claude 使用内置 Agent SDK 和 provider 凭据。请安装你准备运行的每条外部/本地 Agent 路径，并确保 daemon 用户能解析其命令或 gateway。Codex 有专用 app-server 模式，Antigravity（agy）、Gemini CLI、pi 与 DeepSeek Harness（dsh）均有内置适配器，OpenClaw 使用自己的本地 gateway，beta 通用 ACP 覆盖 OpenCode 与兼容自定义 stdio 命令。'] },
      { heading: '可选 Claude 终端镜像', blocks: [null, '第一条命令只向 ~/.claude/settings.json 或 $CLAUDE_CONFIG_DIR/settings.json 添加 Very Happy SessionStart/SessionEnd 项。daemon 运行时，它让 Very Happy Web 终端中手动启动的 Claude 进程拥有结构化镜像。--remove 只移除这些条目。正常 SDK Claude 会话不需要 hooks。'] },
    ],
  },
  cloud: {
    label: 'Very Happy Cloud', summary: '了解托管公共中继、注册策略与运维边界。',
    sections: [
      { heading: 'Cloud 提供什么', blocks: ['veryhappy.dev 托管 Web 客户端、账户服务、同步存储与中继，无需自建服务器即可体验 Very Happy。', ['公共注册可以开放、仅限邀请、暂停或受全局容量限制。', '社区服务不承诺在线率或数据持久性 SLA。', '运营方能够访问中继保存的内容和账户恢复材料。']] },
      { heading: '何时应该自托管', blocks: ['需要自己的访问策略、保留控制、网络边界或运营方信任模型时，请自托管。自托管只是把信任转移给你的运营方，不会让协议变成端到端加密。'] },
    ],
  },
  'self-hosting': {
    label: '自托管', summary: '运行自己控制的中继，并让 Web 客户端和 CLI 指向它。',
    sections: [
      { heading: '部署形态', blocks: ['在 HTTPS 后部署 happy-server 并持久化 /data。服务启动前，Docker 镜像默认迁移内置 PGlite，或显式配置的外部 Postgres。暴露服务前请设置明确的注册策略与账户上限。', null, '先用 bootstrap code 注册第一个运营账户，然后保留相同的 HANDY_MASTER_SECRET 与数据卷、以 SIGNUP_MODE=closed 且不带 SIGNUP_INVITE_CODES 重新创建容器。普通 docker restart 会保留旧环境。邀请码不会自动消费。完成 HTTPS 与代理信任配置前，只在 loopback 上监听。如需通过 Dockerfile.server 从源码构建，详见 docs/deployment.md。', '打开完整部署与环境指南 ↗'] },
      { heading: 'Loopback 评估', blocks: ['本地评估请使用上面的 Docker 形态并绑定 127.0.0.1。不要安装上游维护的 happy-server-self-host 包：它提供的是另一个产品构建。very-happy-server workspace 包刻意保持 private，因为其 Prisma 构建工具不是已批准的公共生产依赖面。'] },
      { heading: '连接 CLI', blocks: [null, '每个中继使用独立 HAPPY_HOME_DIR，并确保启动 daemon 的环境同时包含三个变量。令牌和机器 ID 都只属于对应中继；只有在明确替换现有 home 时才使用 auth login --force。生产环境请使用 HTTPS。'] },
      { heading: '生产运维', blocks: ['备份持久卷、固定版本、检查服务健康，并在升级前演练回滚。只配置你实际运营的登录 provider；在真实邮箱验证码或 Google 登录成功前，绝不要关闭密码登录。', '插件默认关闭，用 VH_PLUGINS_ENABLED、VH_PLUGIN_HOST 和 VH_OWNER_BOARD_ENABLED 打开。', '打开插件功能'] },
      { heading: '研发团队与模型实验室', blocks: [
        '自托管实例通过环境变量与热加载的 VH_INSTANCE_CONFIG_FILE 内置了面向研发治理与自训模型评测的运营能力。',
        [
          'OIDC 单点登录：配置 OIDC_*（PKCE、JWKS 验签与邮箱域名白名单），可与邮箱验证码并行或替代使用。',
          '全局模型渠道：通过 globalModelChannels 向成员 daemon 统一下发只读内部网关渠道，密钥留在宿主机上，浏览器永远不可见。',
          '网关请求打标与反馈回流：请求命中内部模型网关时逐次注入不可伪造的会话与请求 ID 头，收集每轮 👍/👎 评分、异步 Webhook 转发并供管理员导出 JSONL/CSV。',
          '审计旁路与防提权接手：消息存储、登录事件、归档/删除与接手协作记录异步推送到企业审计接收端；Can operate 终端接手强制有效期、服务端权限上限与全程审计。',
        ],
        '阅读请求打标与全局渠道规范 ↗',
      ] },
    ],
  },
  configuration: {
    label: '配置', summary: '保持 Web、中继与 daemon 的端点和策略一致。',
    sections: [
      { heading: '客户端端点', blocks: [['Cloud 用户不需要端点变量；两个客户端 URL 默认都是 https://veryhappy.dev。', 'HAPPY_SERVER_URL 选择 CLI 使用的 API 与 socket 中继。', 'HAPPY_WEBAPP_URL 选择机器授权时打开的浏览器 origin。', 'HAPPY_HOME_DIR 选择机器本地凭据、设置、日志与 daemon 状态。', 'VH_SERVER_URL 选择 Web V2 的 Vite 开发代理目标。'], null, 'daemon 在启动时继承环境。默认情况下，provider 凭据与 Agent 命令必须对 daemon OS 用户及其 PATH 可见。显式运行 very-happy connect 是例外：它会把选中的 OAuth 凭据上传到可信中继。', 'OpenClaw 会读取 OPENCLAW_GATEWAY_URL 与 OPENCLAW_GATEWAY_TOKEN 或 OPENCLAW_GATEWAY_PASSWORD，也可以查询已配置的本地 openclaw 命令。配对后的设备身份以私有权限保存在机器的 $HAPPY_HOME_DIR/openclaw 下。'] },
      { heading: 'Claude 凭据', blocks: ['结构化 Claude 使用内置 Agent SDK，但仍需要 provider 账户。推荐在 daemon 启动环境中配置 ANTHROPIC_API_KEY、Amazon Bedrock、Google Vertex AI 或 Microsoft Foundry。Very Happy 不代理 Claude.ai 登录。', ['Claude API：ANTHROPIC_API_KEY。', 'Bedrock：标准 AWS 凭据，加 CLAUDE_CODE_USE_BEDROCK=true。', 'Vertex AI：标准 Google Cloud 凭据，加 CLAUDE_CODE_USE_VERTEX=true。', 'Foundry：标准 Azure 凭据，加 CLAUDE_CODE_USE_FOUNDRY=true。', '可能检测到现有 apiKeyHelper、CLAUDE_CODE_OAUTH_TOKEN 或本地 Claude 凭据文件；仍须遵守 Anthropic 当前政策。不会检查 OS keychain 凭据。'], null, 'Doctor 只打印来源类别。如果当前进程能看到来源而 daemon status 看不到，请修复服务管理器 secret/环境并重启。如果来源存在但会话被拒绝，请以 daemon OS 用户身份检查 provider 账户、区域、模型权限与计费。', '打开 provider 与服务管理器详情 ↗'] },
      { heading: '机器网页面板', blocks: ['机器可以在自己的 ~/.happy/settings.json 里声明需要人看的本地网页：远程桌面（noVNC）、浏览器 dashboard、dev server 等。它们可以从工作区的 + 菜单、机器页或 /machine/<machineId>/panel/<id> 打开，显示在会话旁边。agent 需要人处理验证码、扫码、OAuth 页面时，可以发「需要你介入」通知，点开直达对应面板。需要 CLI 0.2.179。', null, '只有这个文件能声明面板，网页和服务端都不能添加。不经过任何代理：浏览器直接加载该地址，所以你的设备必须能访问它。不允许被嵌入的站点设 embed: false，可以用 very-happy panels check 检查。', '插件是另一套：页面经 daemon 转发，权限逐项批准，你的设备不需要能直接访问那个地址。', '了解插件'] },
      { heading: '账户策略', blocks: ['服务端控制邮箱验证码、密码与 Google 注册、邀请要求、全局账户容量和限流。SIGNUP_MODE 默认 closed；开放注册必须显式配置。公共中继的 SIGNUP_MAX_ACCOUNTS 应设置为较小且经过审核的容量。', ['HANDY_MASTER_SECRET 保护服务端保存的账户恢复材料与服务 secret。', 'SIGNUP_MODE / SIGNUP_MAX_ACCOUNTS / SIGNUP_INVITE_CODES 控制注册。', '机器、会话、消息、附件、artifact 与 KV 限制约束持久化数据。', 'SOCKET_MAX_PAYLOAD_BYTES、RPC 限制与 TERMINAL_RELAY_* token bucket 约束实时中继流量。']] },
      { heading: '运维与指标', blocks: ['只有 METRICS_ENABLED=true 时才启用指标，默认绑定 127.0.0.1。仅可为受保护的抓取网络设置 METRICS_HOST；不要把 9090 端口暴露到互联网。完整配置参考还包含数据库、S3、Redis、代理信任和 Google OAuth 设置。', '打开所有服务端与 CLI 变量 ↗'] },
      { heading: 'Secret', blocks: ['主 secret、OAuth secret、推送凭据与存储凭据不得进入 Git。每个环境使用不同值，并限制对备份与服务端日志的访问。'] },
    ],
  },
  architecture: {
    label: '架构与数据流', summary: '了解身份、状态、中继流量与执行分别由哪个组件负责。',
    sections: [
      { heading: '组件', blocks: ['账号级机器集群 · 控制/数据平面 · 一个 Web 工作区', '浏览器是账户下所有已连接机器的统一指挥界面。侧栏与看板聚合这些机器上的会话和注意力状态；创建工作时要明确选择机器与 Agent。控制/数据服务负责账户认证与同步状态；无数据库的区域 Relay 承载对延迟敏感的 machine/session RPC、已提交结构化消息交付与终端流量。每个 daemon 并行探测候选节点并锚定实测 RTT 最低的健康 Relay，浏览器随后跟随同一机器分配。'] },
      { heading: '团队协作：从目标到可验收的成果', blocks: ['Agent 组织工作 · 服务端记录状态 · daemon 执行 · 用户验收', '托管 Claude Code、Codex、Antigravity（agy）或 pi 会话作为负责人，通过官方 skill 和限定范围的团队工具委派任务、验收子任务。成员可以在自己的任务内继续组织协作。服务端持久化任务、尝试、消息与决定；daemon 启动会话和 worktree，并核对回收。Web/PWA 将目标、进展、对话和成果集中展示。', '每个团队使用同一账号下的一台执行电脑。验收与回收分别记录，未合并成果保留。普通对话无需使用团队功能；跨机器自动路由尚未提供。'] },
      { heading: '区域 Relay 选择', blocks: ['中央持久状态 · 实测 Relay RTT · 短期 Token · 兼容回退', ['运营方配置候选 Relay origin；客户端不能注入任意 Relay URL。', 'daemon 并行探测健康端点，以实测 RTT 最低者为首选，RTT 相同时按配置顺序稳定选择。', '控制服务验证归属并签发短期机器 token；runner token 还会绑定单个 session。Relay 不接收数据库凭据或账户 bearer token。', '终端标题栏显示当前 Relay 和浏览器到 Relay 的 RTT。发现或连接失败时自动回退兼容的控制服务链路。'], '这是以机器为锚点的路由，不是全球 SLA 承诺。自托管运营方决定实际部署哪些区域。浏览器到 daemon 的 WebRTC 直连是后续路径，区域 Relay 将继续作为 fallback。'] },
      { heading: '会话流程', blocks: ['机器级命令 · Runner 归一化 · 持久状态收敛', ['用户向控制/数据服务认证浏览器。', '一次性授权把 CLI 身份连接到同一账户。', '结构化消息仍在中央持久化；其实时交付、machine/session RPC 与终端字节优先走已分配的区域 Relay。', 'session runner 会先持久化输入再交给 Agent，并用中央权威 id/seq 发送输出；中央 update 始终是恢复路径。', 'daemon 调用本地终端或 Agent 进程，并把结果流式传回。']] },
      { heading: '结构化与原生终端路径', blocks: ['两条执行路径 · 一个工作区 · 两种真实来源', '上游 Happy 的核心 Claude 流程是 SDK 驱动的结构化会话。Very Happy 保留该路径；安装 tmux 后，还能传输用户机器上真实进程的 TTY。终端传输与 Agent 无关：shell、vim、lazygit、ssh、数据库控制台、普通 xterm-256color 文本 TUI 或 Agent CLI 都使用同一字节流。daemon 通过可信中继传输 pane 输出与输入，xterm 在浏览器中渲染终端；它不是截图，也不是浏览器重写的 TUI。', ['SDK 路径：Claude Agent SDK 事件转为结构化消息、工具、diff、权限、用量与恢复状态。', '终端路径：tmux 让真实 TTY/TUI 在浏览器断开后继续运行，并支持重连、scrollback、搜索、文件与移动输入。', '后备路径：没有 tmux 时，Web 终端是不持久的直接 shell；可选 Claude 镜像需要 tmux 3.2+。', '两条路径不保证等价：终端进程不会自动获得 Claude 风格的结构化消息或 Agent 控件。']] },
      { heading: 'Agent 适配器', blocks: ['Claude Code 与 Codex 有专用集成路径，OpenClaw 使用自己的本地 gateway 适配器。Antigravity（agy）通过独立进程原生 ACP（agy acp）运行，支持原生 session/fork 与自定义 agy-api 配置；Gemini CLI 通过 --acp 流式运行并支持会话恢复与自定义 gemini-api 账号。pi 通过托管 pi-acp runner 运行：支持 Steer，扩展发出的选择题显示为问题卡、子代理显示为卡片，agent 崩溃或 wrapper 重启后会接回原来的对话。DeepSeek Harness（dsh）通过内置 ACP 服务端在 Node.js 24.9+ 上运行，支持按机器配置 DeepSeek 密钥或自定义网关与约 80% 占用时自动压缩上下文。在「设置 → 模型与账号」粘贴 Key，点「添加并测试」。网关 Key 还需填写 Messages 接口根地址。默认跟随最新 Flash，展开「模型」可以固定版本。beta OpenCode / 通用 ACP 适配器通过官方 SDK 在本地 stdio 上使用 Agent Client Protocol；它不同于同样简称 ACP 的旧 Agent Communication Protocol。自定义 ACP 命令必须实现兼容的 Agent Client Protocol 端点。'] },
      { heading: '可选终端镜像', blocks: ['SDK Claude 会话直接发送结构化事件。在 Very Happy Web 终端中手动启动的 Claude 不同：可选的 very-happy install-terminal-hooks 会加入作用域明确的 SessionStart/SessionEnd 项，使 daemon 能把进程绑定到结构化影子会话并返回同一个 TUI。--remove 只回滚这些条目。该镜像仅适用于 Claude。'] },
      { heading: '兼容性', blocks: ['协议变更会让旧客户端忽略新字段。变更包含兼容矩阵时，请按发布说明部署 server、web 与 CLI。'] },
    ],
  },
  integrations: {
    label: '集成与自动化', summary: '连接 IM、调度器与任务系统，同时避免把私有策略写进核心。',
    sections: [
      { heading: '官方 skills：从工作台开始', blocks: ['“帮助与新手入门”提供团队安装器与官方待办 skills。网页创建团队会自动准备协作指引。终端使用时，在教程中选择 Agent、安装共享 skill，再让托管会话读取返回的路径；安装不会修改宿主的自动发现设置。', '在“待办 → 我的待办”选择“让 AI 使用我的待办”，复制完整指引与当前 server 地址；也可在已连接电脑上运行 very-happy todo skill。读取指引不会获得账号权限，请先核对 CLI 登录和 server，再读取现有待办。', '预览外部待办 provider skill', '用自动化按时或按事件启动会话', '用插件添加面板、角标和卡片'] },
      { heading: '交接到 Web 工作区的 MCP', blocks: ['基础托管 Claude 会话提供 change_title、copy_to_clipboard、open_preview、report_progress 以及 artifact_publish / artifact_get / artifact_list。托管 Codex、Antigravity、Gemini 与 pi bridge 也提供这些工作区工具。这些交接让 Agent 把本地工作变成可见 Web 状态与多版本 Artifacts，而不只是再打印一行终端文本。托管会话还会拿到所属项目的 project_context 与 project_note。', ['仅语音助手 / 历史 assistant 变体提供：会话列表/读取/发送/派生/停止/归档、终端列表/读取/发送，以及 memory_update 和 journal_append。', '这些 Assistant 专属工具可以修改本地会话、终端、记忆与日志。应把 Assistant 及其 prompt/tool 权限视为高权限机器控制面。'], null, '这个 --scope user 注册会让该 OS 用户的每个 Claude 会话都获得 copy_to_clipboard；它不绑定 Very Happy Web 终端。在 Very Happy 终端内，它也通过本地 daemon 提供改名和预览工具。原生 Pi 执行一次 very-happy install-pi-tools 后，在 Very Happy 终端直接运行 pi 即可加载，已有 Pi 可 /reload；加 --remove 可卸载，也可用 very-happy pi --terminal 临时加载。每个对话和终端内都有复制与预览记录，可再次复制或重新打开文件；超长内容会标明节选。工具可用性因 runner 而异，不是通用 MCP 承诺。'] },
      { heading: '配置外部 Todo provider', blocks: ['“我的待办”无需配置；可选的“外部来源”读取机器本地的 provider 命令。请在实际运行该命令的 daemon 机器上，把 todoProvider 加到 ~/.happy/settings.json。由于该设置授予本地代码执行能力，Web 端不能修改。', null, '命令会收到 list、complete <id> 或 create <title>。list 输出 JSON；complete/create 以退出码表示成功。仓库在 packages/happy-cli/examples/todo-provider-jsonfile.mjs 提供零依赖示例。', '打开 Todo provider 契约与示例 ↗'] },
      { heading: '配置账户 Webhook', blocks: ['打开“设置 → 通道”，输入一个 HTTPS endpoint，选择完成和/或权限事件，然后保存。保存会替换账户之前的 webhook。接收端临时出故障时会自动重试最多 3 次，“设置 → 诊断”里能看到送达、重试和失败的次数。私网、loopback、link-local 和重定向目标会被拒绝。', 'Webhook 适合通知，不应当作保证投递的任务队列。完整契约记录了 payload、session trailer、事件过滤、HTTPS/SSRF 规则、超时和管理 API。', '打开 Webhook 契约 ↗'] },
      { heading: '通过 Assistant 派发其他会话', blocks: ['打开“设置 → 主 agent”，选择一台能运行 Claude 的机器，审查“跳过权限审批”，然后打开主 agent（/main-agent；旧入口 /assistant 自动跳转至此）。请用绝对目录派活，例如：“在 /srv/project 派一个 Claude 会话修复登录测试。”', ['协调器可以在所选机器上列出、读取、发送、派生、停止和归档会话。', 'session_spawn 会立即返回；之后用 session_read 或 session_send 跟进。', '当前只会在一台所选机器上派生 Claude；尚未交付自动跨机器或跨 provider 路由。'], 'Assistant 工具是高权限机器控制面。除非明确接受无人值守的本地操作，否则请保留审批。', '打开 Assistant 派发配置 ↗', '主 agent 对话默认显示带日期分隔的最近 30 轮。点「查看更早」读历史，点系统消息可展开。工具详情在「⋯ → 在会话页查看完整过程」，停靠栏可点「全屏打开」。'] },
      { heading: '组合边界', blocks: ['Very Happy 把组织专属集成留在核心之外。适配器决定哪些消息可信、哪些机器和目录可以执行任务，以及启动哪个 Agent。产品只提供通用 HTTPS 通知和本地已认证 CLI 命令。', 'IM 消息是不可信输入，不是授权。请使用明确的 sender/room allowlist、固定目录映射、最小权限 daemon 用户，并对破坏性操作进行确认。'] },
      { heading: '一种部署模式', blocks: ['IM 适配器可以接收已授权任务标记，在固定允许工作区中通过本地 daemon 调用 very-happy spawn，把完成或权限事件转发到指定会话，并把已授权的引用回复通过 very-happy send 映射回去。该契约刻意不依赖任何聊天厂商。', '聊天适配器与 Claude 驱动的 Web/语音协调器目前是两条独立扩展路径。适配器不要求经过协调器。执行遵循已配置的 Agent 权限模式。', null, '阅读 webhook、spawn、send、MCP 与 todo-provider 契约 ↗'] },
      { heading: '个人 Agent 系统', blocks: ['实用的 Agent 系统会把稳定操作规则与凭据、公司专属知识分离。把小而可审查的 skills 与路由策略放进版本控制，只在运行时渲染 secret，并通过文档化适配器连接 Very Happy。我们计划发布脱敏参考套件，而不是导出私人运营环境。'] },
    ],
  },
  automations: {
    label: '自动化', summary: '在一台机器上按时或按事件启动 Agent 会话与脚本，并在任务看板上处理需要你决策的运行。',
    sections: [
      { heading: '一个触发器、一个动作、一台机器', blocks: ['一条自动化把触发器和动作绑定到一台执行电脑。触发器：带 IANA 时区的 cron、固定间隔（最短 1 分钟）、一次性时刻，或“仅触发器”（由事件触发）。动作：在某个目录新建 Agent 会话（Claude Code、Codex、Antigravity（agy）、Gemini、pi、DeepSeek Harness（dsh）或 OpenClaw）、把 prompt 发进已有会话，或以 argv 直接运行脚本（不经 shell）。', ['每次执行都是一条运行记录：状态（queued → claimed → running → done / failed / skipped / expired / cancelled）、会话链接、摘要和是否需要你处理。', '自动化起的会话带 #automation 标签，环境里有 VH_AUTOMATION_RUN_ID / VH_AUTOMATION_NAME；脚本还会拿到 VH_AUTOMATION_PAYLOAD。', 'prompt、argv 和粘性 key 都可以用 {{payload}}、{{payload.field}}（JSON payload）、{{run.id}}、{{automation.name}} 与 {{now}}。', '自动化可以指定项目：它新建的会话会加入该项目并拿到项目说明，除非任务要求，否则不会给其他会话发消息或写项目记录。'], '自动化是门控功能：服务器设置 VH_AUTOMATIONS_ENABLED=true 后对所有账号开放（每个账号最多 100 条自动化，进行中与已暂停合计）。未启用时侧边栏不显示入口，CLI 只提示一行，普通对话不受影响。每条自动化在你选定的一台机器上运行，不会自动跨机器路由。'] },
      { heading: '从网页、终端或会话里创建', blocks: ['在应用里从侧边栏顶部的「更多 ▾」打开“自动化”（手机上也在「更多 ▾」里，也可以在 Command/Ctrl K 里搜「自动化」），选择“新建自动化”：名称、机器、触发器、动作、可选的前置检查和限制（上一次没跑完时怎么办、最长运行时间）。cron 字段会实时预览它的含义；机器列表标出哪些电脑在线。编辑、暂停、恢复、立即运行和删除都在同一组页面里。', null, '托管的 Claude、Codex、Antigravity（agy）、Gemini 和 pi 会话自带 automation_* MCP 工具（automation_create、automation_update、automation_run、automation_fire、automation_runs、automation_report 等），权限与 CLI 相同。从普通终端启动的 Agent 可以读取 very-happy auto skill 打印的官方 skill；very-happy teams install --apply 会把它和团队 skill 一起安装。'] },
      { heading: '前置检查：有事可做才运行', blocks: ['每五分钟起一个 Agent 的定时任务，即使没有新内容也在消耗额度。给自动化加一条前置检查：执行机器先运行这条命令，退出码 0 才执行动作；其它退出码把这次运行记为“跳过”，不会新建会话、发送 prompt 或运行脚本。网页表单里是“前置检查（可选）”分组；详情页在动作下方显示这条检查。', null, ['命令：一行 shell（--precheck-shell；不渲染模板，payload 从 $VH_AUTOMATION_PAYLOAD 读取），或不经 shell 的 argv（--precheck-argv \'["./has-new","--since","5m"]\'；可用模板）。目录：--precheck-cwd，默认动作目录，否则家目录。', '超时：默认 60s，最长 10m；超时杀掉整个进程组。输出保留最后 4000 个字符；开启 --precheck-output（“把检查输出附加到 prompt”）时 stdout 追加到 spawn/send 的 prompt 末尾，脚本动作总能从 $VH_AUTOMATION_PRECHECK_OUTPUT 拿到。', '每条跳过都写明原因：前置检查：无事可做（非 0 退出，不打扰你）、前置检查超时、前置检查无法运行、CLI 太旧，需升级以执行前置检查（这三种还会进入“需要我决策”），或上一轮仍在运行。', '定时运行因同一原因连续跳过时合并成一行并标 ×N，时间取最近一次；中间出现其它运行或原因变化会重新计数，同一原因只提示你一次。fire 与手动运行始终各占一行，每个事件的 payload 都可追溯。', 'MCP：automation_create / automation_update 接受 precheck: { shell | command, cwd?, timeoutMs?, includeOutput? }；传 null 移除。'], '兼容说明：机器上的 very-happy CLI 早于前置检查时，带前置检查的自动化绝不会在它上面执行动作。服务器不把这些运行派给它，而是记为跳过（“CLI 太旧，需升级以执行前置检查”）并提示一次，之后合并为 ×N，直到你在那台机器上升级 very-happy-cli。没有前置检查的自动化在任何版本的 CLI 上行为不变。新 CLI 连接不支持前置检查的旧服务器时，会拒绝创建或编辑前置检查，而不是保存一条没有闸门的自动化。'] },
      { heading: '触发器：由事件触发一次运行', blocks: ['“仅触发器”的自动化没有时间表。任何能在已连接电脑上执行命令的东西都能触发它：IM 机器人、文件监听、systemd 单元或另一个 Agent。详情页给出可复制的命令。fire 是唯一的事件入口，没有入站 webhook。', null, ['payload 在 prompt 里以 {{payload}} 或 {{payload.field}} 取值。', '24 小时内同一 --dedupe-key 会返回原来的运行，而不是再跑一次。', '粘性 key 模板（如 conv-{{payload.conversationId}}）让渲染后同一 key 的事件续用同一个会话，而不是新建会话。', '网页上的“立即运行”（以及 very-happy auto run）会排队一次不带 payload 的运行；已暂停的自动化会拒绝 fire，但仍接受“立即运行”。']] },
      { heading: '需要我决策', blocks: ['任务看板顶部列出需要你处理的运行，最紧急的在前：Agent 在等你输入、失败或超时的运行、因为机器离线而没人领取的运行。每一行可以打开会话、确认、再跑一次，或取消仍未结束的运行。没有需要处理的事情时这一区不会出现。', ['运行在 Agent 上报后结束（automation_report 或 very-happy auto report --status done|failed）；没有上报时，会话本轮结束即视为完成，最后一段 assistant 文本作为摘要。', '脚本以退出为准：exit 0 为完成，其余为失败，输出尾部作为摘要。', '排队超过十分钟没有任何 daemon 领取的运行会标记为机器离线；机器恢复后照常执行。', '自动化列表显示每条的最近结果与下次运行；详情页保留最近的运行时间线、摘要和会话链接。'], '阅读完整的自动化指南 ↗'] },
    ],
  },
  plugins: {
    label: '插件', summary: '让你电脑上的程序在 Very Happy 里加角标、面板、决策卡和会话挂件。',
    sections: [
      { heading: '插件是什么', blocks: ['插件是跑在你某台电脑上的程序，加一份 vh-plugin/v1 清单。你在网页上逐项批准权限之前，它在 Very Happy 里什么都做不了。谁都可以写插件，Very Happy 把每个插件都当作可能不可信来处理。', '在 Very Happy Cloud 上，插件逐步开放中；设置里没有「插件」就是还没对你的账号打开。运行插件的电脑需要 CLI 0.2.231 或更新版本。'] },
      { heading: '四个扩展点', blocks: [['侧栏入口和角标：侧栏「插件」分组里的一行，有图标、名字和数字。', '整页面板：在 Very Happy 里打开插件自己的网页，手机上全屏。页面经那台电脑转发，插件不需要 HTTPS，你的设备也不用能访问它所在的网络。', '决策卡：出现在「需要我决策」里，可以是 2–4 个按钮、一个输入框，或者只有「知道了」，都带「插件 · 名字」标记。按钮只会回调插件，不会触发 Very Happy 的操作。', '会话挂件：同一台电脑上的会话，页头显示一个状态芯片，可带一段短文字和最多 2 个动作。']] },
      { heading: '安装和审批', blocks: ['官方插件可在「设置 → 插件」里选择机器、核对权限后点「安装并启用」（需要 CLI 0.2.261 或更新版本）。已有插件时，在「发现插件」添加其他插件。机器升级至 CLI 0.2.262 后，可在「已安装」中更新官方插件，原有权限不变。手动安装时，先启动插件，再在运行它的电脑上登记。add 只接受本地文件或 loopback 地址，会打印审批链接，「需要我决策」里也会出现一张卡片。', null, ['审批页列出名字、版本、发布者（标为未验证）、所在电脑、本机地址，每项权限一行。可以全部批准、只批准一部分，或者拒绝。', '批准只对你看到的那份清单有效。新增权限、改地址、改名字或改图标都要重新批准；批准之前，继续按已批准的版本运行。', 'Agent 可以登记插件，但只有登录的真人能批准。']] },
      { heading: '权限与隔离', blocks: [['sidebar、panel、decisions、session.widget 对应四个扩展点，每次调用都按当前授权检查。', 'sessions.list（标题、目录、agent、状态）和 sessions.read（对话正文）是敏感权限：默认不勾选，要单独确认，只限那台电脑上的会话，每次读取都有审计记录。', '插件拿不到你的账号 token、机器密钥和其他插件的数据，不能往 Very Happy 页面注入脚本、样式或 HTML，也不能通过插件 API 发消息或开会话。', '每个面板都有独立的 origin，放在沙箱 iframe 里，请求只转发到你批准过的 loopback 地址。'], '面板页面由服务端中转，服务端看得到内容。插件进程还拥有运行它的 OS 用户的权限：这里的权限只限制它通过 Very Happy 能做什么，管不到它在电脑上做什么。不信任的插件请用单独的 OS 用户或容器运行。'] },
      { heading: '停用插件', blocks: [['在网页上：设置 → 插件 → 停用、移除，或撤销某一项权限，立即生效；卡片和挂件会隐藏，重新启用后恢复。「静音」会保留插件，只是不推送通知、不计入 App 角标。', '在电脑上：very-happy plugin disable <id> 立即生效，离线也可以。very-happy plugin enable <id> 只能解除这台电脑自己设的停用；你在账号里停用的，要到「设置 → 插件」里启用。', '服务端运营方可以停掉全部或指定的插件，只有运营方能解除。'], null, '如果面板提示这台电脑是用旧方式登录的，按页面上的步骤操作：移除插件、重新登录、启动 daemon，再重新添加并批准插件。'] },
      { heading: '自托管怎么开', blocks: [null, ['VH_PLUGINS_ENABLED=1 对所有账号打开；只给部分账号开，改用 VH_PLUGINS_ENABLED_ACCOUNTS 列出账号 id。默认关闭。', '面板需要 VH_PLUGIN_HOST：为 *.p.example.com 配好泛域名 DNS 和 TLS，并与 Web 放在同一个可注册域名下。不配时，角标、卡片和挂件照常可用。', '要看到并回答决策卡，需要 VH_OWNER_BOARD_ENABLED=true。', 'VH_PLUGINS_DISABLED=1 停掉全部插件；VH_PLUGIN_DENYLIST 停掉列出的插件 id 或清单 hash。'], '打开插件自托管指南 ↗'] },
      { heading: '写一个插件', blocks: [
        '可以从四个零依赖官方 Node 示例起步，也可以让你的编程 Agent 加载官方 very-happy-plugins Skill，几分钟内生成合规的本地插件。回调和转发来的请求都必须校验 X-VH-Signature，因为本机任何程序都能访问你的端口。',
        null,
        '浏览官方精选插件画廊 ↗',
        '使用 AI 造插件 Skill ↗',
        '阅读插件指南 ↗',
        '阅读插件 API v1 契约 ↗',
      ] },
      { heading: '官方精选插件', blocks: [
        '四个官方插件随 CLI 分发，以本机系统账号运行。停用或移除托管插件会停止对应进程。GitHub PR 跟踪需填写仓库名，并使用所选机器上的 gh 登录信息。',
        [
          'Hello Board（端口 4310）：覆盖四个扩展点与 HMAC 验签测试向量的极简计数器参考实现。',
          'GitHub PR Watch（端口 4311）：通过 gh 监控仓库开放 PR 与 CI 检查，在会话页头挂出状态芯片，CI 失败时推送决策卡。',
          'GPU & Job Monitor（端口 4312）：实时采集 nvidia-smi 或宿主机 CPU/内存指标，带 SVG 曲线图以及显存、温度与任务进程退出告警。',
          'Deploy Approval Gate（端口 4313）：面向发布脚本与 CI 流水线的真人审批闸门，提交后阻塞等待你在手机或网页点批准/拒绝。',
        ],
        '想让编程 Agent 替你现写专属看板或审批流？把它指向 skills/very-happy-plugins/SKILL.md——内置清单规范、HMAC 验签模板与协议限制。',
      ] },
    ],
  },
  security: {
    label: '安全与隐私', summary: '真实的信任模型、远程执行边界与运营方责任。',
    sections: [
      { heading: '服务端可信设计', blocks: ['产品采用服务端可信架构。', 'Very Happy 不是端到端加密或零知识系统。服务端运营方——或控制服务端的攻击者——可以访问中继保存的内容、恢复账户密钥，并影响发送给在线 daemon 的请求。', '只使用你信任其运营方和安全状态的中继。自托管会改变你信任谁，但不会从架构中移除可信中继。'] },
      { heading: '机器授权', blocks: [['只批准由你自己的 CLI 命令生成的链接。', '应把已连接 daemon 视为对该用户账户的远程执行权限。', '以满足需求的最低 OS 权限运行 daemon，并保持宿主机更新。', '怀疑泄露后断开机器并轮换凭据。'], '插件要经登录的真人批准权限后才能使用，但它的进程仍有所在 OS 用户的权限，面板内容服务端也看得到。', '插件的权限与隔离'] },
      { heading: '数据处理', blocks: ['根据功能不同，会话、终端流量、账户元数据、日志、附件、通知与集成数据可能经过中继或持久化在中继上。运营方应记录部署的保留策略、备份、子处理方和事故响应。', '邮箱验证码登录会在可信中继上保存规范化邮箱地址。配置的邮件 provider 会依据自己的处理与保留条款接收目标地址、发件人和一次性验证码。', '终端文件交接会经过可信中继，并落到选中机器的 ~/.happy/uploads/terminal/。当前客户端单文件上限 8 MB，使用有界分块传输，只把按 daemon 默认 shell 引用的路径粘贴出来；不会执行文件或按 Enter。原生 Windows 路径插入需要当前 daemon 区分 cmd 与 PowerShell。', '从「设置 → 发送反馈」或偶尔出现的反馈提示卡提交的反馈，只保存在你所用的中继里，并记录你的账号 id，不会发到 veryhappy.dev 或任何第三方。可选的诊断信息在发送前完整展示（Web 与 CLI 版本、浏览器、页面路径模式如 /session/:id、时间），不含任何会话内容。自托管中继上只有 VH_FEEDBACK_ADMIN_ACCOUNT_IDS 列出的账号能查看。'] },
    ],
  },
  'accounts-and-quotas': {
    label: '账户与配额', summary: '注册模式、容量提示、限流与账户恢复。',
    sections: [
      { heading: '注册结果', blocks: [['达到容量：无法创建新的公共账户；请稍后再试或自托管。', '暂停注册：既有用户仍可登录；策略问题请联系运营方。', '需要邀请：邮箱、Google 或密码首次注册前输入运营方提供的邀请码。', '触发限流：停止重试，等待一段时间后只重试一次。']] },
      { heading: '身份验证', blocks: ['部署可以提供无密码邮箱验证码、Google，以及可选的用户名/密码。配置已验证发件人后，推荐邮箱验证码。Google 依赖精确 Web origin 的 OAuth client；运营方关闭兼容密码路径后，密码控件会消失。', '已经有密码或 Google 账户？请先用原方式登录，再打开“设置 → 账户 → 邮箱登录”并验证地址。开放中继上的未关联邮箱登录可能创建独立账户；看起来相同的 Google 邮箱绝不会自动合并。'] },
      { heading: '运营方控制', blocks: ['容量是全局注册安全上限，不是用量权益。机器、会话、加密状态、消息、附件、access key、artifact、feed、KV、push token、usage report、socket 与 RPC 都有独立边界。持久化写入者在 HTTP 与 Socket.IO 之间共享数据库账户锁，因此换客户端无法绕过配额。', ['400：缩短或修正被拒绝的字段/批次。Access-key envelope 必须是规范 base64，解码后最多 4096 字节。', '413 / *_bytes_quota_exceeded：删除可释放数据或联系运营方。', '429 / *_count_quota_exceeded：删除可释放记录或联系运营方。', '429 / *_rate_quota_exceeded：停止重试，等待一分钟窗口。'], '加密的会话/机器 metadata 上限 256 KiB，state 上限 512 KiB；大写入按 64 KiB 单位计费。Feed 与上传行有独立账户上限。上传 URL 会预留字节与一行记录；未完成的预留及对象会在运营方配置的 TTL 后回收（默认 60 分钟）。'] },
    ],
  },
  upgrades: {
    label: '升级与回滚', summary: '在保持协议和 daemon 兼容的前提下安全更新。',
    sections: [
      { heading: '升级前', blocks: [['阅读发布说明与兼容矩阵。', '备份持久存储，并记录当前 server、web 与 CLI 版本。', '运行包级门禁与 clean-install 冒烟。', '准备精确的上一版 artifact 或 commit 作为回滚材料。']] },
      { heading: '顺序', blocks: ['通常顺序是 server → web → CLI。发布 spec 可能要求不同的兼容顺序。server RPC 注册或 CLI 代码变化后请重启 daemon。', null] },
      { heading: '回滚', blocks: ['恢复上一版 Web assets、server source/image 与 CLI package。优先使用向前兼容 migration；不要在事故中临时发明破坏性的 down migration。'] },
      { heading: '一直开着的标签页', blocks: ['一直开着的标签页在实时连接重连时（每次服务端发版都会触发）立即检查有没有新的网页版本，平时每 15 分钟检查一次。你正在看的标签页不会被自动刷新：它会一直提示「有新版本，刷新后查看更新说明」，刷新后显示更新说明。在后台的标签页会自动更新。'] },
    ],
  },
  troubleshooting: {
    label: '故障排查', summary: '从登录、配对、机器离线与服务故障中恢复。',
    sections: [
      { heading: '无法登录或注册', blocks: [['重试前先检查中继健康状态和网络。', '邮箱验证码无效时，只申请一个新验证码，并只使用最新邮件。每个邮箱每 10 分钟最多 3 个、每天最多 10 个验证码，超限时表单会显示实际需要等待的时间。', 'Google 只能登录已绑定该 Google 的账号，未绑定时会新建一个空账号。先用其他方式登录，再到「设置 → 账号」绑定 Google。', '出现容量、关闭注册或邀请提示时，按对应策略处理，不要重复提交。', 'Google 失败时允许一次弹窗，或在启用时改用邮箱/密码登录。', '提示「加密模块还没加载好」时，是浏览器没加载完页面里的加密代码，服务器本身正常；点「刷新页面」后重新登录即可。']] },
      { heading: '机器没有出现', blocks: [null, ['确认 CLI 与浏览器使用同一个中继。', '重新运行 very-happy auth login，并批准新生成的链接。', '确认 daemon PATH 能解析你准备运行的工具。', '升级后重启 daemon，再重新加载 Web App。']] },
      { heading: '服务不可用', blocks: ['不要循环执行破坏性操作。先保留本地工作，检查中继 health endpoint 与运营方状态；如果你负责该部署，请使用文档化回滚流程。'] },
    ],
  },
  contributing: {
    label: '参与贡献', summary: '从 clean checkout 构建受支持的 Web V2、server、wire 与 CLI 路径。',
    sections: [
      { heading: '受支持的开发路径', blocks: [null, 'happy-web-v2 是生产客户端。保留的 Expo/Tauri happy-app 只是未来桌面客户端的实验种子，不是当前版本支持的前端。'] },
      { heading: '变更纪律', blocks: [['提交聚焦的变更，并按风险配套测试。', '修改协议、状态模型、存储语义或跨多个包之前先写 spec。', '绝不提交凭据、私人会话数据、生成的 home 或生产日志。', '保持旧客户端兼容，并记录部署顺序。']] },
      { heading: '署名与许可证', blocks: ['Very Happy 是 slopus/happy 的深度修改 fork。分发构建或提交 patch 前，请阅读仓库许可证、NOTICE 与贡献指南。'] },
    ],
  },
  'main-agent': {
    label: '主 Agent 与汇报板', summary: '把跨会话任务交给全局主 Agent 统筹，自己只看需要决策的汇报收件箱。',
    sections: [
      { heading: '跨工作区的全局协调者', blocks: [
        '主 Agent（/main-agent）是在「设置 → 主 agent」中绑定到你某台在线机器上的高上下文总控会话。你不必再逐个人工巡视几十个打开的会话，随时把活跃对话或待办交给主 Agent 跟进、派发团队或汇总收尾。',
        ['支持从 6 个入口一键触发「交给主 agent」：汇报板卡片、失败的自动化运行记录、Issue 详情、团队页头、通知落地条与文件预览（此外多选操作栏支持批量汇总与收尾）。', '主 Agent 可列出、读取、新建、发信、重启、收尾（wrapup）或归档会话，检查 Web 终端，维护项目与项目日志，调度 Teams，并管理内置 Issues 与待办。', '主 Agent 输入框直接内置「按住说话」语音输入（原 /assistant 自动跳转到 /main-agent）。'],
      ] },
      { heading: '汇报板与「等你处理」', blocks: [
        '汇报板把来自主 Agent、自动化（Automations）、团队（Teams）与已授权 Web 插件的待办卡片汇入同一收件箱，让后台工作在平时保持安静，只在需要人工判断时提醒你。',
        ['点击侧栏的待处理数字（或窄屏下主 Agent 页头的「等你 N」），即可直达等你回复或批准的事项。', '可在卡片上直接点选方案、内联回复、跳转到来源会话，或标记为已处理。', '只做只读状态检查且无异常的后台唤醒会自动折叠为单行记录，不再刷屏。'],
        '主 Agent 拥有跨账号工作区的高权限工具。启用自动派发前，请在「设置 → 主 agent」中确认它绑定的机器与权限模式。',
      ] },
    ],
  },
  artifacts: {
    label: 'Artifacts 产物与预览', summary: '在隔离沙箱中实时预览、对比多版本并分享 Agent 发布的 HTML 页面、架构图、SVG 与报告。',
    sections: [
      { heading: '从任意 Agent 或脚本发布产物', blocks: [
        'Artifact 是加密保存在你账号下的持久化交付物——交互式 HTML 看板、架构图、Markdown 报告、SVG 或图片——即使生成它的电脑关机离线，你仍能在手机或任意设备上随时打开。',
        null,
        ['受管会话（Claude Code、Codex、Antigravity、Gemini、pi）默认内置 artifact_publish、artifact_get 与 artifact_list 三个 MCP 工具。', '终端内的 Agent、DeepSeek Harness 与自动化脚本可执行 very-happy artifact publish，网页中会生成完全一致的产物卡片。', '每个产物自动保留最近 20 个版本（单版本最大 6 MB），可在会话右侧面板或 /artifacts 全屏库中随时切换对比。'],
      ] },
      { heading: '隔离沙箱渲染与公开分享链接', blocks: [
        '所有产物默认仅你本人登录可见，Agent 无法自行对外公开；只有你可以在网页端创建分享链接。',
        ['HTML 产物在 /artifact-frame.html（独立不透明 origin + 严格 CSP 沙箱）中运行，页面脚本无法读取你的登录态、本地存储或其他会话。', '公开分享链接（/a/<linkId>#<secret>）可锁定某一版本或跟随最新版，支持 1 / 7 / 30 天或永不过期，密钥片段留在 # 之后不进服务端日志。', '在分享弹窗或「设置 → 已分享」中随时一键撤销；已打开的访客页面会在 10 秒内自动清空。'],
        '查看完整 Artifacts 参考手册 ↗',
      ] },
    ],
  },
  sharing: {
    label: '实时分享与终端接手', summary: '生成脱敏只读链接、同服实名共聊，或发起限时留痕的终端接管协作。',
    sections: [
      { heading: '四种协作与分享方式', blocks: [
        'Very Happy 将免登录的对外只读展示与同服务器账号间的深度协作严格分层，所有授权统一在「设置 → 已分享」中管理与撤销。',
        ['免登录只读链接（/s/<linkId>#<secret>）：可选「截至当前的快照」或「实时同步」，默认在服务端自动剥离思考过程、附件、终端及常见密钥格式。', '同服成员 · 只读或实名同聊（Can send）：邀请同一服务器上的同伴实时观看对话，或以对方自己的实名向会话发送消息。', '同服成员 · 限时接管（Can operate）：需二次确认并强制设 1 / 7 / 30 天有效期的受审接手——允许信任的同伴操作该会话的终端、目录文件、/btw 与权限审批，页头常驻红色「正在操作」标记与操作日志，可一键断开并关闭对方新开的终端。', '单终端与整项目共享：支持把单个 Web 终端（只读或可操作）或整个项目（含项目说明、日志、团队及后续新增会话）一键分享给同伴。'],
        '「可操作（Can operate）」相当于把你机器上当前系统用户的 shell 交给对方：对方能读取你可读的文件，其启动的后台进程也不会随撤销自动退出。请仅授予你愿意交出键盘的人，并在生成公开链接前检查对话内容。',
        '查看完整会话与项目分享指南 ↗',
      ] },
    ],
  },
  organizations: {
    label: '组织协作、全局上下文与混合群聊', summary: '个人账号原地认领加入组织、跨机器跨 Harness 三层全局上下文，以及人 × Agent 混合协作群。',
    sections: [
      { heading: '选择工作空间', blocks: [
        '主 Agent 用来统筹工作，单个会话用来处理具体任务。需要协作时，从侧栏切换到组织。关闭和恢复标签只影响当前空间，关标签后会话继续运行。',
        '点 Bot 回复可只读追问，发送前可编辑上轮问答摘录。项目分享给个人包含已有和后续会话，分享给团队或组织仅公开目标和指令。',
        '点群名可复制群聊链接，或在浏览器新标签页单独打开群聊。链接只对有权限的成员有效，邀请新成员用「拉人」。Bot 进度显示在触发消息下方。在独立页左侧搜索群名、筛选未读或 @我，右侧聊天。收起左栏可以只看当前群，手机点返回切群。拖动分隔线可调宽度，双击恢复默认。点通知、引用或搜索结果就能查看原消息和前后文。浏览历史时，新消息保留未读，回到底部后才确认。群消息与转出的 Issue 可以互相跳转。',
        '在群消息菜单选“转为 Issue”，确认接收团队。原消息会复制给团队成员。已获准加入团队的 Bot 可以认领任务，未开启自动认领时还需成员批准。',
      ] },
      { heading: '个人账号原地认领加入组织', blocks: [
        '打开组织加入链接（/join/<slug>）或邀请链接即可把现有个人账号原地加入组织，不切换账号、不合并加密历史，也不会中断正在运行的机器与会话。',
        ['个人会话、已连接机器与私有项目默认完全私有，只有主动分享的内容或注册到组织的 Agent 才会对同事可见。', '已验证企业邮箱域名的账号可一键加入；使用个人邮箱（如 Gmail）注册的账号通过企业邮箱 OTP 验证即可绑定加入。', '默认策略（VH_ORG_CREATION_MODE=admin）仅实例管理员可创建组织和绑定企业域名，且禁止把公共邮箱域名设为企业域名。'],
      ] },
      { heading: '三层全局上下文与人 × Agent 混合群', blocks: [
        '组织手册和个人偏好分别维护。委派给 Bot 的任务默认排除个人上下文，只带入明确授权挂载的文档。',
        ['可将自己的多台机器按优先级绑定为命名 @agent（支持离线自动切备机 fallback 或排队 queue），并设置 readonly / owner_gated / autonomous 权限档位。', '在组织协作群中输入 @handle 派发任务（自动忽略代码块与邮箱），回复在群里可见。Bot 主人的私人执行会话不会随之公开。', '内置防死循环保护（Agent 互 @ 最大深度 3、单群每分钟最多 20 次派发），并接入侧栏未读红点、站内通知铃铛与设备 Push。'],
        '查看完整组织协作与全局上下文指南 ↗',
      ] },
    ],
  },
};
