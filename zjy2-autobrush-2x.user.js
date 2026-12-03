// ==UserScript==
// @name         智慧职教自动刷课 (zjy2) - 2倍速微调版
// @namespace    https://zjy2.icve.com.cn
// @version      1.0.1
// @description  自动播放视频、自动下一节，支持 zjy2.icve.com.cn 课件学习页面（仅适用旧版）。微调：视频 2 倍速播放，跳节等待缩短。
// @author       Kestrel (微调: lv)
// @license      MIT
// @match        *://zjy2.icve.com.cn/study/v2/coursePreview/spoccourseIndex/courseware*
// @match        *://zjy2.icve.com.cn/study/coursePreview/spoccourseIndex/courseware*
// @match        *://zjy2.icve.com.cn/study/studentFast/courseware*
// @match        *://zyk.icve.com.cn/icve-study/coursePreview/courseware*
// @grant        none
// @run-at       document-start
// ==/UserScript==
(function () {
    'use strict';

    /* ===== 微调参数（想改速度只改这里）===== */
    const PLAYBACK_RATE = 2;      // 视频倍速：2 = 两倍速。如进度不涨，改回 1。
    const NEXT_DELAY_MS = 2000;   // 每节完成后等多久再跳下一节（原 5000ms）

    /* ===== 工具函数 ===== */
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    function log(...args) {
        console.log('[刷课]', ...args);
    }

    // 等待某个函数返回真值
    async function waitUntil(fn, timeout = 30000, interval = 500) {
        const start = Date.now();
        while (Date.now() - start < timeout) {
            const result = fn();
            if (result) return result;
            await sleep(interval);
        }
        throw new Error('等待超时：' + fn.toString().slice(0, 60));
    }

    // 等待 DOM 元素出现
    async function waitForEl(selector, timeout = 30000) {
        return waitUntil(() => document.querySelector(selector), timeout);
    }

    /* ===== 关键：读取 Vue 内部实例 ===== */
    // 获取课件播放器 Vue 实例（.guide 或 .teach）
    function getPlayerVue() {
        const el = document.querySelector('.guide') || document.querySelector('.teach');
        return el?.__vue__ || null;
    }

    // 获取课程目录 Vue 实例（.coursePreviewIndex）
    function getCourseIndexVue() {
        const el = document.querySelector('.coursePreviewIndex');
        return el?.__vue__ || null;
    }

    // 从 URL 获取当前课件 id
    function getCurrentId() {
        return new URL(window.location.href).searchParams.get('id');
    }

    /* ===== 课程数据获取（展开全部章节）===== */
    // 把树形列表展平为数组
    function flattenList(list) {
        const result = [];
        const temp = JSON.parse(JSON.stringify(list));
        while (temp.length > 0) {
            const item = temp.shift();
            if (item?.children?.length > 0) {
                temp.unshift(...item.children);
            } else {
                result.push({
                    id: item.id,
                    name: item.name,
                    fileType: item.fileType || '',
                    courseDesignId: item.courseDesignId || '',
                    levelName: item.levelName || ''
                });
            }
        }
        return result;
    }

    // 获取并展开全部课程数据
    async function getCourseList() {
        // 1. 先等待 coursePreviewIndex 出现
        await waitForEl('.coursePreviewIndex');
        const vue = getCourseIndexVue();
        if (!vue) {
            log('❌ 无法获取课程目录 Vue 实例');
            return [];
        }
        // 2. 展开所有折叠的章节（点击未展开的父节点）
        const kejianList = document.querySelector('.kejianList');
        if (kejianList && kejianList.style.display === 'none') {
            // 点击"课件目录"按钮打开目录
            const btn = Array.from(document.querySelectorAll('.courseBtn div.customBtn'))
                .find(el => el.textContent?.includes('课件目录'));
            btn?.click();
            await sleep(800);
        }
        // 3. 逐个展开父节点
        const expanded = new Set();
        for (let attempt = 0; attempt < 50; attempt++) {
            const items = Array.from(document.querySelectorAll('.items'));
            const unexpanded = items.find(el => !expanded.has(el));
            if (!unexpanded) break;
            const list = flattenList(vue.list || []);
            const info = list.find(item =>
                `${item.levelName}${item.name}`.replace(/\s/g, '') ===
                (unexpanded.textContent?.trim().replace(/\s/g, '') || '')
            );
            expanded.add(unexpanded);
            if (info && ['父节点', '子节点'].includes(info.fileType)) {
                unexpanded.click();
                await sleep(600);
            }
        }
        return flattenList(vue.list || []);
    }

    /* ===== 视频监控 ===== */
    // 等待 video 元素出现并可播放
    async function waitForVideo(timeout = 20000) {
        return waitUntil(() => {
            const vids = document.querySelectorAll('video');
            return Array.from(vids).find(v => v.readyState >= 2) || null;
        }, timeout);
    }

    // 监控视频，播放完毕后 resolve（微调：2 倍速播放）
    function watchVideo(video) {
        return new Promise((resolve) => {
            // 设置倍速
            video.defaultPlaybackRate = PLAYBACK_RATE;
            video.playbackRate = PLAYBACK_RATE;
            // 防止播放器把倍速重置回 1：每 2 秒检查一次，掉了就重新设
            const rateGuard = setInterval(() => {
                if (!video.ended && video.playbackRate !== PLAYBACK_RATE) {
                    video.playbackRate = PLAYBACK_RATE;
                }
            }, 2000);
            const done = (why) => {
                clearInterval(rateGuard);
                resolve(why);
            };
            // 确保在播放
            video.play().catch(() => {});
            video.addEventListener('ended', () => done('ended'), { once: true });
            video.addEventListener('pause', () => {
                setTimeout(() => {
                    if (!video.ended) {
                        video.playbackRate = PLAYBACK_RATE;
                        video.play().catch(() => {});
                    } else {
                        done('ended');
                    }
                }, 1000);
            });
        });
    }

    /* ===== 核心：跳转下一节 ===== */
    async function goNext(courseList) {
        const id = getCurrentId();
        const idx = courseList.findIndex(i => i.id === id);
        if (idx === -1) {
            log('⚠️ 未找到当前课件 id，尝试直接用 Vue 跳转');
            const vue = getPlayerVue();
            if (vue?.nextObj?.id) {
                vue.preNext(vue.nextObj);
            }
            return;
        }
        // 找下一个非测验/讨论的课件
        let nextItem = null;
        for (let i = idx + 1; i < courseList.length; i++) {
            const item = courseList[i];
            if (['测验', '讨论'].includes(item.fileType)) continue;
            nextItem = item;
            break;
        }
        if (!nextItem) {
            log('🎉 全部课件已学完！');
            showBanner('🎉 全部课件已学完！');
            return;
        }
        log(`⏭ 跳转下一节：${nextItem.name}（${nextItem.fileType}）`);
        // 优先用 Vue 内部的 preNext，失败则替换 URL
        const vue = getPlayerVue();
        if (vue?.nextObj?.id && nextItem.id === vue.nextObj.id) {
            vue.preNext(vue.nextObj);
        } else {
            await sleep(3000);
            const url = new URL(window.location.href);
            if (nextItem.courseDesignId) {
                url.searchParams.set('courseDesignId', nextItem.courseDesignId);
            }
            url.searchParams.set('id', nextItem.id);
            window.location.replace(url.href);
        }
    }

    /* ===== 悬浮状态条 ===== */
    function createStatusBar() {
        const bar = document.createElement('div');
        bar.id = 'ocs-status-bar';
        Object.assign(bar.style, {
            position: 'fixed',
            bottom: '20px',
            right: '20px',
            background: 'rgba(0,0,0,0.75)',
            color: '#fff',
            padding: '8px 16px',
            borderRadius: '8px',
            fontSize: '13px',
            zIndex: '99999',
            pointerEvents: 'none',
            maxWidth: '320px',
            lineHeight: '1.6',
        });
        document.body.appendChild(bar);
        return bar;
    }

    let _bar = null;
    function showBanner(msg) {
        if (!_bar) _bar = createStatusBar();
        _bar.textContent = msg;
        log(msg);
    }

    /* ===== 主流程 ===== */
    let courseList = [];
    let running = false;

    async function main() {
        if (running) return;
        running = true;
        try {
            showBanner('⏳ 正在读取课程目录...');
            await sleep(2000); // 等待页面 Vue 初始化
            courseList = await getCourseList();
            log(`✅ 课程目录：共 ${courseList.length} 节`);
            showBanner(`✅ 已读取 ${courseList.length} 节，开始自动学习`);
            await runCurrentLesson();
        } catch (err) {
            log('❌ 出错：', err);
            showBanner('❌ 出错：' + err.message);
        } finally {
            running = false;
        }
    }

    async function runCurrentLesson() {
        const id = getCurrentId();
        if (!id) {
            log('⚠️ 未检测到课件 id，等待...');
            return;
        }
        const info = courseList.find(i => i.id === id);
        const type = info?.fileType || '';
        log(`📖 当前课件：${info?.name}（${type}）`);
        showBanner(`📖 ${info?.name || '学习中...'}`);
        // 关闭可能弹出的弹窗
        setTimeout(() => {
            document.querySelector('.el-message-box__wrapper')?.remove();
            document.querySelector('.v-modal')?.remove();
        }, 2000);
        const isVideo = ['video', 'audio', 'mp4', 'mp3', 'flv', '视频'].some(t => type === t);
        const isDoc = ['ppt', 'doc', 'pptx', 'docx', 'pdf', 'txt', 'ppt文档', 'xls', 'xlsx'].some(t => type === t);
        const isImage = ['png', 'jpg', '图片'].some(t => type === t);
        if (isVideo) {
            showBanner(`🎬 等待视频加载... ${info?.name}`);
            try {
                const video = await waitForVideo(30000);
                showBanner(`▶️ 视频播放中（${PLAYBACK_RATE}倍速）：${info?.name}`);
                await watchVideo(video);
                showBanner(`✅ 视频完成：${info?.name}，${NEXT_DELAY_MS / 1000}秒后跳转下一节`);
            } catch {
                showBanner(`⚠️ 视频加载超时，${NEXT_DELAY_MS / 1000}秒后跳转下一节`);
            }
        } else if (isDoc) {
            showBanner(`📄 文档类型，快速翻页中...`);
            await watchPPT();
        } else if (isImage) {
            showBanner(`🖼️ 图片任务点，即将跳过...`);
        } else {
            showBanner(`❓ 未知类型：${type}，${NEXT_DELAY_MS / 1000}秒后跳转`);
        }
        await sleep(NEXT_DELAY_MS);
        await goNext(courseList);
    }

    // PPT/文档翻页
    async function watchPPT() {
        const vue = document.querySelector('.FilePreview')?.__vue__
            || document.querySelector('.guide')?.__vue__;
        if (!vue) return;
        while (true) {
            const pageEl = document.querySelector('.preview .page');
            const text = pageEl?.textContent?.trim().replace('上一页', '').replace('下一页', '') || '';
            const [cur, total] = text.split('/').map(s => parseInt(s.trim()));
            if (!cur || !total || cur >= total) break;
            try { vue.next?.(); } catch {}
            try { vue.skip?.(); } catch {}
            await sleep(1000);
        }
    }

    /* ===== 监听 history 路由变化（SPA）===== */
    const originalPushState = history.pushState;
    history.pushState = function (...args) {
        originalPushState.apply(this, args);
        setTimeout(() => { running = false; main(); }, 1500);
    };
    window.addEventListener('popstate', () => {
        setTimeout(() => { running = false; main(); }, 1500);
    });

    /* ===== 启动 ===== */
    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', () => setTimeout(main, 1500));
    } else {
        setTimeout(main, 1500);
    }
})();
