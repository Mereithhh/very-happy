/**
 * B-1034 bilingual copy for Organizations, Org Join, Mixed Human×Agent Rooms,
 * Named Org Agents, and the 3-Layer Global Context Stack.
 */
export function orgRoleLabels(zh: boolean) {
    return zh ? { guest: '访客', member: '成员', admin: '管理员', owner: '所有者' }
        : { guest: 'Guest', member: 'Member', admin: 'Admin', owner: 'Owner' };
}

export function orgCopy(lang: string) {
    const zh = lang.toLowerCase().startsWith('zh');
    return {
        zh,
        roles: orgRoleLabels(zh),
        orgsTitle: zh ? '组织协作' : 'Organizations',
        orgsSubtitle: zh
            ? '分享会话和项目，找同事的 Bot 帮忙。需要时再开启群聊和团队任务。'
            : 'Share sessions and projects or ask a teammate’s bot. Turn on rooms and team tasks when needed.',
        createOrg: zh ? '创建组织' : 'Create organization',
        creating: zh ? '创建中…' : 'Creating…',
        confirmCreate: zh ? '确认创建' : 'Create',
        cancel: zh ? '取消' : 'Cancel',
        save: zh ? '保存' : 'Save',
        saving: zh ? '保存中…' : 'Saving…',
        edit: zh ? '编辑' : 'Edit',
        delete: zh ? '删除' : 'Delete',
        remove: zh ? '移除' : 'Remove',
        confirmRemove: zh ? '确认移除' : 'Confirm remove',
        enter: zh ? '进入' : 'Open',
        copyJoinLink: zh ? '复制加入链接' : 'Copy join link',
        copiedJoinLink: (url: string) => zh ? `已复制加入链接：${url}` : `Copied join link: ${url}`,
        refresh: zh ? '刷新' : 'Refresh',
        membersCount: (n: number) => zh ? `${n} 位成员` : `${n} members`,
        agentsCount: (n: number) => zh ? `${n} 个 Bot` : `${n} bots`,
        roomsCount: (n: number) => zh ? `${n} 群聊` : `${n} rooms`,
        unreadBadge: (n: number) => zh ? `${n} 条未读` : `${n} unread`,
        noOrgsTitle: zh ? '还没有加入任何组织' : 'No organizations yet',
        noOrgsDesc: zh
            ? '打开管理员分享的 /join/<slug> 链接或邀请链接即可原地认领个人账号加入。'
            : 'Open a /join/<slug> or invite link from your org admin to claim your existing account in place.',
        unsupportedTitle: zh ? '当前服务端尚未启用组织协作' : 'Organizations not enabled on this server',
        unsupportedDesc: zh
            ? '升级 Very Happy Server 后即可使用组织认领、全局上下文与混合协作群。'
            : 'Upgrade your Very Happy Server to use organization claiming, global context, and mixed rooms.',

        // Create org form
        createOrgHeading: zh ? '创建新组织（实例管理员）' : 'Create organization (instance admin)',
        orgNameLabel: zh ? '组织名称' : 'Organization name',
        orgSlugLabel: zh ? '组织标识（加入链接 /join/slug）' : 'Organization slug (/join/<slug>)',
        orgDomainsLabel: zh ? '企业邮箱域名（可选，逗号分隔）' : 'Company domains (optional, comma-separated)',
        orgDescLabel: zh ? '简介（可选）' : 'Description (optional)',

        // Join screen
        joinTitle: (name: string) => zh ? `加入 ${name}` : `Join ${name}`,
        joinNotFound: zh ? '未找到该组织，请检查链接。' : 'Organization not found. Check the link.',
        joinLoadFailed: zh ? '加载组织信息失败。' : 'Failed to load organization details.',
        joinPrivacyTitle: zh ? '个人账号原地认领，数据完全隔离' : 'Claim in place — your personal data stays private',
        joinPrivacyBody: zh
            ? '你的个人会话、已连接机器、私有项目和密钥不会自动共享给组织，运行中的 Agent 也不会中断。只有你主动分享的会话或注册到组织的 Agent 才会对同事可见。'
            : 'Your personal sessions, connected machines, private projects, and keys are never shared automatically, and running daemons stay uninterrupted.',
        joinAlreadyMember: (name: string, role: string) => zh ? `你已经是 ${name} 成员（${role}）` : `You are already a member of ${name} (${role})`,
        joinEnterHub: zh ? '进入组织协作空间' : 'Open organization',
        joinViaInvite: (name: string) => zh ? `使用邀请链接加入 ${name}` : `Join ${name} with invite`,
        joinOneClick: (email: string) => zh ? `使用已验证邮箱 ${email} 一键加入` : `Join in one click as ${email}`,
        joinJoining: zh ? '加入中…' : 'Joining…',
        joinVerifyEmailLabel: (domains: string[]) => zh
            ? `验证企业邮箱（${domains.length > 0 ? domains.map(d => `@${d}`).join(' / ') : '输入工作邮箱'}）`
            : `Verify work email (${domains.length > 0 ? domains.map(d => `@${d}`).join(' / ') : 'company email'})`,
        joinSendCode: zh ? '发送验证码' : 'Send code',
        joinResendCode: zh ? '重发' : 'Resend',
        joinCodeLabel: zh ? '输入 6 位邮箱验证码' : 'Enter 6-digit verification code',
        joinVerifyBtn: zh ? '验证并加入' : 'Verify & join',
        joinReclaimBtn: (name: string) => zh ? `确认认领空账号邮箱并加入 ${name}` : `Reclaim empty-account email & join ${name}`,
        joinEmptyConflict: zh
            ? '该企业邮箱曾注册过一个空账号（0 台机器、0 条会话）。确认后会将该邮箱认领到你当前账号并加入组织。'
            : 'This work email is tied to an empty account (0 machines, 0 sessions). Confirm to reclaim it onto your current account.',
        joinActiveConflict: zh
            ? '该企业邮箱已绑定另一个有活跃数据的 Very Happy 账号。为防数据混淆不自动合并，请直接用该邮箱登录，或联系组织管理员处理。'
            : 'This work email already belongs to an active account with machines or sessions. Sign in with that email directly or contact an org admin.',

        // Tabs
        tabRooms: zh ? '协作群' : 'Rooms',
        tabPeople: zh ? '成员与 Bot' : 'People & Bots',
        tabShared: zh ? '共享内容' : 'Shared',
        tabContext: zh ? '组织上下文' : 'Org Context',

        // Rooms
        newRoom: zh ? '新建群聊' : 'New room',
        backToRooms: zh ? '返回群列表' : 'All rooms',
        roomName: zh ? '群名称' : 'Room name',
        roomVisibility: zh ? '可见性' : 'Visibility',
        visOrg: zh ? '组织内可见' : 'Organization-wide',
        visPrivate: zh ? '私密（仅受邀成员）' : 'Private (invited only)',
        initialAgents: zh ? '初始拉入的组织 Agent' : 'Initial org agents',
        addAgentPlaceholder: zh ? '+ 拉入 Agent' : '+ Add agent',
        emptyRoomList: zh ? '还没有群聊，点击上方创建第一个人 × Agent 混合群。' : 'No rooms yet. Create your first mixed human-agent room above.',
        selectRoomTitle: zh ? '选择一个协作群' : 'Select a room',
        selectRoomDesc: zh ? '在群里输入 @handle 即可唤醒对应成员机器上的 Agent 协作处理。' : 'Mention @handle in a room to dispatch a colleague\'s registered agent.',
        emptyMessages: zh ? '还没有消息。输入 @ 即可提及同事或唤醒组织 Agent。' : 'No messages yet. Type @ to mention teammates or summon an org agent.',
        composerPlaceholder: zh ? '发消息，输入 @ 提及同事或唤醒组织 Agent…（Enter 发送，Shift+Enter 换行）' : 'Message room, type @ to mention teammates or agents… (Enter to send, Shift+Enter newline)',
        send: zh ? '发送' : 'Send',
        viewWorkCard: zh ? '查看 Agent 工作会话（只读）' : 'Inspect agent session (read-only)',
        watchLiveSession: zh ? '实时旁观会话' : 'Watch live session',
        reply: zh ? '回复' : 'Reply',
        copyText: zh ? '复制' : 'Copy',
        copiedText: zh ? '已复制消息内容' : 'Copied message',
        replyingTo: (name: string) => zh ? `回复 ${name}` : `Replying to ${name}`,
        participantsBtn: (n: number) => zh ? `${n} 位成员` : `${n} participants`,
        addColleaguePlaceholder: zh ? '+ 拉同事进群' : '+ Add colleague',
        addedColleague: zh ? '已邀请同事加入群聊' : 'Colleague added to room',
        removedParticipant: zh ? '已移出群聊' : 'Removed from room',
        retryDispatch: zh ? '重试' : 'Retry',
        retryingDispatch: zh ? '重试中…' : 'Retrying…',
        retriedDispatch: (h: string) => zh ? `已重新派发 @${h}` : `Re-dispatched @${h}`,
        cancelledDispatch: (h: string) => zh ? `已停止 @${h} 的本次派单` : `Stopped @${h} dispatch`,
        dispatchFailed: zh ? '执行失败' : 'Failed',
        dispatchTimedOut: zh ? '执行超时' : 'Timed out',
        dispatchCancelled: zh ? '已停止' : 'Stopped',
        dispatchAwaiting: zh ? '等待你确认' : 'Needs confirmation',
        splitWatch: zh ? '分屏旁观' : 'Split watch',
        quickAgentTitle: (orgName: string) => zh ? `10 秒把你的 Agent 带进 ${orgName}` : `Bring your agent into ${orgName} in 1 click`,
        quickAgentDesc: (host: string, handle: string) => zh
            ? `将当前在线机器 ${host} 一键注册为 @${handle}（默认 readonly 安全只读模式），马上能在群里 @ 协作。`
            : `Register your online machine ${host} as @${handle} (safe readonly default) so colleagues can mention it in rooms.`,
        quickAgentBtn: (handle: string) => zh ? `一键注册 @${handle}` : `Register @${handle}`,
        dismiss: zh ? '暂不需要' : 'Dismiss',
        dispatchOffline: zh ? '机器离线排队中' : 'Queued (machine offline)',
        dispatchRunning: zh ? '执行中…' : 'Running…',
        dispatchQueued: zh ? '等待派发…' : 'Dispatching…',
        systemLabel: zh ? '系统提示' : 'System',

        // Getting started strip inside Org Hub
        gsTitle: zh ? '3 步上手组织协作' : 'Get started in 3 steps',
        gsStep1Title: zh ? '1. 注册命名 Agent' : '1. Register a named agent',
        gsStep1Desc: zh ? '把你的一台或多台机器绑定成 @handle（支持主/备自动切换）。' : 'Bind one or more of your machines to an @handle with automatic failover.',
        gsStep2Title: zh ? '2. 创建人 × Agent 协作群' : '2. Create a mixed room',
        gsStep2Desc: zh ? '拉入同事与多个 Agent，通过 @handle 协作并随时点开只读工作会话。' : 'Bring teammates and agents together; @mention any agent and inspect its read-only session.',
        gsStep3Title: zh ? '3. 维护三层全局上下文' : '3. Set org & global context',
        gsStep3Desc: zh ? '组织手册与个人偏好分开维护。委派给 Bot 的任务默认排除个人上下文。' : 'Manage organization rules separately. Delegated Bots exclude personal context by default.',

        // Agents & Members
        agentsHeading: zh ? '组织 Bot' : 'Organization Bots',
        agentsSub: zh ? '说明能解决什么问题，选择可分享的上下文，再用只读问询调试。可在这里暂停接单。' : 'Describe your skills, choose context and test a read-only question. Pause new requests here.',
        registerAgent: zh ? '注册我的 Agent' : 'Register agent',
        editAgent: zh ? '编辑 Agent' : 'Edit agent',
        membersHeading: (n: number) => zh ? `组织成员 (${n})` : `Members (${n})`,
        membersSub: (name: string) => zh ? `已原地认领加入 ${name} 的同事与服务账号` : `Teammates and service accounts claimed into ${name}`,
        backfillBtn: zh ? '按域名补录已有同事' : 'Backfill domain members',
        backfillingBtn: zh ? '补录中…' : 'Backfilling…',
        createInviteBtn: zh ? '生成邀请链接' : 'Create invite link',

        // Global Context Settings
        globalCtxTitle: zh ? '全局上下文' : 'Global Context',
        globalCtxNavSub: zh ? '在新的个人会话中沿用你的偏好' : 'Reuse your preferences in new personal sessions',
        globalCtxHeader: zh ? '全局上下文（跨机器 · 跨 Harness）' : 'Global Context (Cross-Machine · Cross-Harness)',
        globalCtxBanner: zh
            ? '先写一句常用偏好，保存后新开个人会话试试。支持的 Agent 首轮最多收到 4 KiB 主索引内容。委派给 Bot 的任务默认排除个人上下文。'
            : 'Save a short preference and try it in a new personal session. Supported agents can receive up to 4 KiB of the index on the first turn. Delegated Bots exclude personal context by default.',
        ctxTryExample: zh ? '填入偏好示例' : 'Try a sample preference',
        ctxExample: zh ? '审查代码时，先说最大的风险，再给一个验证方法。' : 'Start each review with the highest risk and one way to check it.',
        ctxTooLong: zh ? '超过首轮的 4 KiB 限制。把重要规则放在开头，或将细节移到子文档。' : 'Over the 4 KiB first-turn limit. Move key rules to the top or put details in a sub-document.',
        ctxUnsaved: zh ? '未保存' : 'Unsaved',

        // ContextDocsEditor
        ctxNewSubdoc: zh ? '新建子文档' : 'New sub-doc',
        ctxSlugPlaceholder: zh ? 'slug，如 coding-style / infra' : 'slug, e.g. coding-style / infra',
        ctxTitlePlaceholder: zh ? '标题，如 工程规范' : 'Title, e.g. Engineering handbook',
        ctxCreateBtn: zh ? '创建' : 'Create',
        ctxIndexLabel: zh ? 'index (主索引)' : 'index (primary)',
        ctxNotCreated: zh ? '未创建' : 'Not created',
        ctxDraft: zh ? '草稿' : 'Draft',
        ctxDocTitlePlaceholder: zh ? '文档标题' : 'Document title',
        ctxHistoryBtn: zh ? '历史' : 'History',
        ctxIndexContentPlaceholder: zh
            ? '写下精简规则。不要填写密码、令牌或其他密钥。'
            : 'Write short instructions. Leave out passwords, tokens and other secrets.',
        ctxSubdocContentPlaceholder: zh
            ? '子文档 Markdown 内容（Agent 通过 context_read 按需读取）…'
            : 'Sub-document Markdown content (loaded on demand via context_read)…',
        ctxSummaryPlaceholder: zh ? '可选：本次修改说明' : 'Optional revision note',
        ctxRevHeading: (n: number) => zh ? `最近版本历史（${n}）` : `Revision history (${n})`,
        ctxRevEmpty: zh ? '暂无历史版本' : 'No revisions yet',
        ctxLoadRev: zh ? '载入到编辑器' : 'Load into editor',
        ctxLoadFailed: zh ? '加载文档失败' : 'Failed to load document',
        ctxSaved: (v: number) => zh ? `已保存 v${v}` : `Saved v${v}`,
        ctxConflict: zh ? '文档已被他人更新，请刷新后重试' : 'Document was updated elsewhere. Refresh and retry.',
        ctxSaveFailed: zh ? '保存失败' : 'Failed to save',
        ctxInvalidSlug: zh ? '请输入有效的子文档 slug（小写字母/数字/连字符）' : 'Enter a valid slug (lowercase letters, digits, hyphens)',
        ctxCreatedSubdoc: (slug: string) => zh ? `已创建子文档 ${slug}` : `Created sub-doc ${slug}`,
        ctxCreateFailed: zh ? '创建失败' : 'Failed to create',
        ctxDeletedSubdoc: zh ? '已删除子文档' : 'Sub-document deleted',
        ctxDeleteFailed: zh ? '删除失败' : 'Failed to delete',

        // ShareDialog org sharing
        shareOrgGroupLabel: zh ? '分享到组织' : 'Share with organization',
        shareOrgReadOnlyLabel: zh ? '分享到组织（只读）' : 'Share with organization (read-only)',
        shareOrgSuccess: (name: string) => zh ? `已分享给组织 ${name}` : `Shared with ${name}`,
        shareOrgFailed: zh ? '分享给组织失败' : 'Failed to share with organization',
    };
}
