const state = {
  currentUser: null,
  currentView: 'feed',
  activeChatUser: null,
  pendingRequestTarget: null,
  selectedFile: null,
  previewUrl: null,
  isRefreshingBadge: false,
  lastMessagesSig: ''
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

function showToast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 2800);
}

async function parseJsonSafe(res) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: res.ok ? 'Invalid server response.' : `Server error (${res.status}). Please try again.` };
  }
}

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...options
    });
  } catch {
    throw new Error('Cannot reach server. Check your internet connection.');
  }
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    if (res.status === 404 && data.error === 'User not found.' && state.currentUser) {
      forceLogout('Session expired — please sign in again.');
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function uploadMediaFile(file) {
  if (!file) return null;
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('File is too large. Maximum size is 15 MB.');
  }
  const fd = new FormData();
  fd.append('media', file);
  let res;
  try {
    res = await fetch('/api/upload', { method: 'POST', body: fd });
  } catch {
    throw new Error('Upload failed. Check your internet connection.');
  }
  const data = await parseJsonSafe(res);
  if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
  return data;
}

function forceLogout(toastMsg) {
  state.currentUser = null;
  state.activeChatUser = null;
  state.lastMessagesSig = '';
  localStorage.removeItem('knot_user');
  if ($('#topbar-search-input')) $('#topbar-search-input').value = '';
  if ($('#discover-search')) $('#discover-search').value = '';
  closeAllModals();
  $('#app-shell').classList.add('hidden');
  $('#auth-screen').classList.remove('hidden');
  if (toastMsg) showToast(toastMsg);
}

function closeAllModals() {
  if ($('#spot-modal-media')) $('#spot-modal-media').innerHTML = '';
  if ($('#spot-modal')) $('#spot-modal').classList.add('hidden');
  if ($('#lightbox-body')) $('#lightbox-body').innerHTML = '';
  if ($('#media-lightbox')) $('#media-lightbox').classList.add('hidden');
  if ($('#post-modal')) $('#post-modal').classList.add('hidden');
  if ($('#request-modal')) $('#request-modal').classList.add('hidden');
}

function avatarHtml(user) {
  if (!user) return `<div class="avatar" style="background:#4f46e5">?</div>`;
  if (user.avatarUrl) {
    return `<img class="avatar" src="${escapeHtml(user.avatarUrl)}" alt="${escapeHtml(user.displayName || user.username)}" style="object-fit:cover" onerror="this.style.display='none'" />`;
  }
  const initials = (user.displayName || user.username || '?')
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return `<div class="avatar" style="background:${escapeHtml(user.avatarColor || '#4f46e5')}">${escapeHtml(initials)}</div>`;
}

function escapeHtml(str = '') {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function timeAgo(iso) {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

// Auth
$$('.auth-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    $$('.auth-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    const isLogin = tab.dataset.tab === 'login';
    $('#login-form').classList.toggle('hidden', !isLogin);
    $('#register-form').classList.toggle('hidden', isLogin);
    $('#auth-error').classList.add('hidden');
  });
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const user = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        identifier: $('#login-identifier').value,
        password: $('#login-password').value
      })
    });
    enterApp(user);
  } catch (err) {
    $('#auth-error').textContent = err.message;
    $('#auth-error').classList.remove('hidden');
  }
});

$('#register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const user = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: $('#reg-email').value,
        username: $('#reg-username').value,
        displayName: $('#reg-displayname').value,
        password: $('#reg-password').value,
        bio: $('#reg-bio').value
      })
    });
    enterApp(user);
  } catch (err) {
    $('#auth-error').textContent = err.message;
    $('#auth-error').classList.remove('hidden');
  }
});

$('#logout-btn').addEventListener('click', () => {
  forceLogout();
});

function enterApp(user) {
  state.currentUser = user;
  state.lastMessagesSig = '';
  localStorage.setItem('knot_user', JSON.stringify(user));
  $('#auth-error').classList.add('hidden');
  $('#auth-screen').classList.add('hidden');
  $('#app-shell').classList.remove('hidden');
  $('#topbar-user-btn').textContent = (user.displayName || user.username).toUpperCase();
  updatePrivacyButton();
  switchView('feed');
  refreshBadge();
}

$('#topbar-user-btn').addEventListener('click', () => switchView('profile'));

$('#topbar-search-input').addEventListener('input', (e) => {
  $('#discover-search').value = e.target.value;
  if (state.currentView !== 'discover') switchView('discover');
  else loadDiscover();
});

$('#open-post-modal-btn').addEventListener('click', () => {
  $('#post-modal').classList.remove('hidden');
});

$('#post-modal-close').addEventListener('click', () => {
  $('#post-modal').classList.add('hidden');
});

function updatePrivacyButton() {
  const btn = $('#privacy-toggle-btn');
  if (!btn || !state.currentUser) return;
  const isPriv = !!state.currentUser.isPrivate;
  btn.textContent = isPriv ? 'Account: Private (Partner Only)' : 'Account: Public';
}

$('#privacy-toggle-btn').addEventListener('click', async () => {
  if (!state.currentUser) return;
  const btn = $('#privacy-toggle-btn');
  btn.disabled = true;
  try {
    const nextPrivate = !state.currentUser.isPrivate;
    const updated = await api('/api/users/privacy', {
      method: 'POST',
      body: JSON.stringify({ userId: state.currentUser.id, isPrivate: nextPrivate })
    });
    state.currentUser = updated;
    localStorage.setItem('knot_user', JSON.stringify(updated));
    updatePrivacyButton();
    showToast(nextPrivate ? 'Account set to Private (partner only)' : 'Account set to Public');
    if (state.currentView === 'feed') loadFeed();
    if (state.currentView === 'profile') loadProfile();
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

// Navigation
$$('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

function switchView(view) {
  const target = $(`#view-${view}`);
  if (!target) return;
  state.currentView = view;
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach((v) => v.classList.add('hidden'));
  target.classList.remove('hidden');

  if (view === 'feed') loadFeed();
  if (view === 'connections') loadConnections();
  if (view === 'discover') loadDiscover();
  if (view === 'spaces') loadSpaces();
  if (view === 'messages') loadMessagesView(true);
  if (view === 'profile') loadProfile();
  if (view === 'timeline') loadTimeline();
  if (view === 'gratitude') loadGratitude();
  if (view === 'journey') loadJourney();
}

async function refreshBadge() {
  if (!state.currentUser || state.isRefreshingBadge) return;
  state.isRefreshingBadge = true;
  try {
    const data = await api(`/api/connections?userId=${state.currentUser.id}`);
    const count = data.incoming.length;
    const badge = $('#nav-req-badge');
    badge.textContent = count;
    badge.classList.toggle('hidden', count === 0);

    const guardText = $('#consent-guard-text');
    if (guardText) {
      guardText.textContent = `${count} pending ${count === 1 ? 'request' : 'requests'}. New messages require mutual approval.`;
    }

    const isPaired = data.connected.length > 0;
    $('#status-pill').innerHTML = isPaired ? '&#9679; Paired' : '&#9679; Solo';

    const partnerCard = $('#partner-card');
    if (isPaired) {
      const p = data.connected[0];
      const streak = await api(`/api/streak?userId=${state.currentUser.id}`);
      const streakNote =
        streak.todaySharedByMe && streak.todaySharedByPartner
          ? 'Both shared today! Streak active'
          : streak.todaySharedByMe
            ? 'You shared today &middot; Waiting for partner'
            : 'Share a photo today to keep your streak!';

      const snapsHtml = (streak.snaps || []).length
        ? `<div class="stack" style="gap:0.5rem;margin-bottom:0.85rem;">
            ${streak.snaps
              .slice(0, 2)
              .map(
                (sn) => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;padding:0.45rem 0.6rem;background:var(--bg-input);border:1px solid var(--border-color);border-radius:8px;">
                <div style="display:flex;align-items:center;gap:0.5rem;min-width:0;">
                  <span style="font-size:0.85rem;">&#128248;</span>
                  <span style="font-size:0.78rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(sn.author?.displayName || 'Partner')} &middot; ${timeAgo(sn.createdAt)}</span>
                </div>
                <a href="${escapeHtml(sn.mediaUrl)}" download="knot-streak-snap" class="btn btn-ghost btn-sm" style="padding:0.2rem 0.5rem;font-size:0.72rem;text-decoration:none;">&#11015; Save</a>
              </div>`
              )
              .join('')}
          </div>`
        : '';

      partnerCard.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;">
          <h3 style="font-size:1rem;">Your Partner</h3>
          <span class="tag-pill" style="background:rgba(249,115,22,0.15);color:#fb923c;border-color:rgba(249,115,22,0.3);font-weight:600;">
            &#128293; ${streak.count}d Streak
          </span>
        </div>
        <div style="display:flex;align-items:center;gap:0.65rem;margin-bottom:0.65rem;">
          ${avatarHtml(p)}
          <div>
            <div style="font-weight:600;font-size:0.92rem">${escapeHtml(p.displayName)}</div>
            <div class="muted" style="font-size:0.8rem">@${escapeHtml(p.username)}</div>
          </div>
        </div>
        <p class="muted" style="font-size:0.78rem;margin-bottom:0.75rem;">${streakNote}</p>
        ${snapsHtml}
        <div class="stack" style="gap:0.5rem;">
          <button id="send-streak-snap-btn" class="btn btn-primary btn-full">&#128293; Send Streak Snap</button>
          <button id="partner-msg-btn" class="btn btn-ghost btn-full">Message Partner</button>
        </div>
      `;
      $('#send-streak-snap-btn').addEventListener('click', triggerStreakSnapUpload);
      $('#partner-msg-btn').addEventListener('click', () => {
        state.activeChatUser = p.id;
        switchView('messages');
      });
    } else {
      partnerCard.innerHTML = `
        <h3 style="font-size:1rem;margin-bottom:0.35rem;">Find Your Partner</h3>
        <p class="muted" style="font-size:0.82rem;margin-bottom:0.85rem;">Connect only with mutual permission to unlock Sanctuary and private Spaces.</p>
        <button id="partner-cta-btn" class="btn btn-primary btn-full">Connect with Partner</button>
      `;
      $('#partner-cta-btn').addEventListener('click', () => {
        switchView('discover');
        setTimeout(() => $('#discover-search')?.focus(), 50);
      });
    }
  } catch (err) {
    console.warn('refreshBadge error:', err.message);
  } finally {
    state.isRefreshingBadge = false;
  }
}

function triggerStreakSnapUpload() {
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = 'image/*,video/*';
  picker.onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    showToast('Uploading Streak Snap...');
    try {
      const uploaded = await uploadMediaFile(file);
      await api('/api/streak/snap', {
        method: 'POST',
        body: JSON.stringify({
          authorId: state.currentUser.id,
          mediaUrl: uploaded.mediaUrl,
          mediaType: uploaded.mediaType
        })
      });
      showToast('Streak Snap sent! 🔥');
      refreshBadge();
    } catch (err) {
      showToast(err.message);
    }
  };
  picker.click();
}

// Feed & Spots (Instagram Story-style)
let spotGroups = [];
let activeGroupIdx = 0;
let activeSpotIdx = 0;

async function loadSpots() {
  if (!state.currentUser) return;
  let spots;
  try {
    spots = await api(`/api/spots?userId=${state.currentUser.id}`);
  } catch (err) {
    console.warn('loadSpots error:', err.message);
    return;
  }
  const bar = $('#spots-bar');

  // Group spots by author
  const map = new Map();
  spots.forEach((s) => {
    if (!s.author) return;
    if (!map.has(s.authorId)) {
      map.set(s.authorId, { author: s.author, items: [] });
    }
    map.get(s.authorId).items.push(s);
  });
  spotGroups = Array.from(map.values());

  const addSpotBtn = `
    <button class="spot-chip" id="add-spot-quick-btn" title="Add to your Spot">
      <div class="spot-ring-empty">
        ${avatarHtml(state.currentUser)}
        <span class="spot-add-badge">+</span>
      </div>
      <span class="spot-name">Your Spot</span>
    </button>
  `;

  const groupBtns = spotGroups
    .map(
      (g, idx) => `
    <button class="spot-chip spot-group-btn" data-idx="${idx}">
      <div class="spot-ring">${avatarHtml(g.author)}</div>
      <span class="spot-name">${escapeHtml(g.author.id === state.currentUser.id ? 'You' : g.author.displayName)}</span>
    </button>`
    )
    .join('');

  bar.innerHTML = addSpotBtn + groupBtns;

  $('#add-spot-quick-btn').addEventListener('click', () => {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = 'image/*,video/*';
    picker.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      showToast('Uploading Spot...');
      try {
        const uploaded = await uploadMediaFile(file);
        await api('/api/spots', {
          method: 'POST',
          body: JSON.stringify({
            authorId: state.currentUser.id,
            mediaUrl: uploaded.mediaUrl,
            mediaType: uploaded.mediaType,
            caption: ''
          })
        });
        showToast('Added to your 24h Spot!');
        loadSpots();
        refreshBadge();
      } catch (err) {
        showToast(err.message);
      }
    };
    picker.click();
  });

  $$('.spot-group-btn').forEach((btn) => {
    btn.addEventListener('click', () => openSpotGroup(Number(btn.dataset.idx), 0));
  });
}

function openSpotGroup(groupIdx, spotIdx) {
  if (groupIdx < 0 || groupIdx >= spotGroups.length) {
    $('#spot-modal-media').innerHTML = '';
    $('#spot-modal').classList.add('hidden');
    return;
  }
  const group = spotGroups[groupIdx];
  if (spotIdx < 0) {
    if (groupIdx > 0) return openSpotGroup(groupIdx - 1, spotGroups[groupIdx - 1].items.length - 1);
    spotIdx = 0;
  }
  if (spotIdx >= group.items.length) {
    return openSpotGroup(groupIdx + 1, 0);
  }

  activeGroupIdx = groupIdx;
  activeSpotIdx = spotIdx;
  const spot = group.items[spotIdx];
  const hrsLeft = Math.max(1, Math.ceil((new Date(spot.expiresAt) - Date.now()) / 3600000));

  $('#spot-progress').innerHTML = group.items
    .map(
      (_, i) =>
        `<div class="spot-progress-seg ${i < spotIdx ? 'done' : i === spotIdx ? 'active' : ''}"></div>`
    )
    .join('');

  $('#spot-modal-author').innerHTML = `
    ${avatarHtml(group.author)}
    <div>
      <div style="font-weight:600">${escapeHtml(group.author.displayName)}</div>
      <div style="font-size:0.78rem;color:#9ca3af">Spot &middot; ${hrsLeft}h left</div>
    </div>
  `;
  $('#spot-modal-media').innerHTML =
    spot.mediaType === 'video'
      ? `<video src="${escapeHtml(spot.mediaUrl)}" controls autoplay playsinline></video>`
      : `<img src="${escapeHtml(spot.mediaUrl)}" alt="Spot" />`;
  $('#spot-modal-caption').textContent = spot.caption || '';
  $('#spot-modal').classList.remove('hidden');
}

$('#spot-prev-btn').addEventListener('click', () => openSpotGroup(activeGroupIdx, activeSpotIdx - 1));
$('#spot-next-btn').addEventListener('click', () => openSpotGroup(activeGroupIdx, activeSpotIdx + 1));

$('#spot-modal-close').addEventListener('click', () => {
  $('#spot-modal-media').innerHTML = '';
  $('#spot-modal').classList.add('hidden');
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeAllModals();
    return;
  }
  if ($('#spot-modal').classList.contains('hidden')) return;
  if (e.key === 'ArrowLeft') {
    openSpotGroup(activeGroupIdx, activeSpotIdx - 1);
  } else if (e.key === 'ArrowRight') {
    openSpotGroup(activeGroupIdx, activeSpotIdx + 1);
  }
});

// Close modals when clicking the backdrop
['post-modal', 'request-modal', 'spot-modal', 'media-lightbox'].forEach((id) => {
  const modal = $(`#${id}`);
  if (!modal) return;
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeAllModals();
  });
});

$('#media-input').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (state.previewUrl) {
    URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = null;
  }
  state.selectedFile = file || null;
  const preview = $('#media-preview');
  if (!file) {
    preview.classList.add('hidden');
    preview.innerHTML = '';
    return;
  }
  const url = URL.createObjectURL(file);
  state.previewUrl = url;
  const isVideo = file.type.startsWith('video/');
  preview.innerHTML = isVideo
    ? `<video src="${url}" controls playsinline></video>`
    : `<img src="${url}" alt="Preview" />`;
  preview.classList.remove('hidden');
});

async function uploadSelectedMedia() {
  return uploadMediaFile(state.selectedFile);
}

function clearComposerMedia() {
  if (state.previewUrl) {
    URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = null;
  }
  state.selectedFile = null;
  $('#media-input').value = '';
  $('#media-preview').classList.add('hidden');
  $('#media-preview').innerHTML = '';
}

async function loadFeed() {
  if (!state.currentUser) return;
  loadSpots();
  let posts;
  try {
    posts = await api(`/api/posts?userId=${state.currentUser.id}`);
  } catch (err) {
    $('#feed-list').innerHTML = `<div class="card muted">${escapeHtml(err.message)}</div>`;
    return;
  }
  const list = $('#feed-list');
  if (!posts.length) {
    list.innerHTML = `
      <div class="empty-feed">
        <div style="font-size:2.2rem;opacity:0.6;">&#128247;</div>
        <h3 style="font-size:1.05rem;">Share Your First Moment</h3>
        <p class="muted" style="max-width:320px;">Tap the + Post button at the top to post a photo, video, or thought for your circle.</p>
      </div>`;
    return;
  }

  list.innerHTML = posts
    .map((p) => {
      const liked = p.likes.includes(state.currentUser.id);
      return `
      <article class="card">
        <div class="post-header">
          <div class="post-author">
            ${avatarHtml(p.author)}
            <div>
              <div style="font-weight:600">${escapeHtml(p.author.displayName)}</div>
              <div class="muted" style="font-size:0.8rem">@${escapeHtml(p.author.username)} &middot; ${timeAgo(p.createdAt)}</div>
            </div>
          </div>
          ${p.authorId === state.currentUser.id ? `<button class="btn btn-ghost btn-sm delete-post-btn" data-id="${p.id}" title="Delete post">&times;</button>` : ''}
        </div>
        ${p.content ? `<div class="post-body">${escapeHtml(p.content)}</div>` : ''}
        ${
          p.mediaUrl
            ? `<div class="post-media">${
                p.mediaType === 'video'
                  ? `<video src="${escapeHtml(p.mediaUrl)}" controls playsinline></video>`
                  : `<img src="${escapeHtml(p.mediaUrl)}" alt="Post media" />`
              }</div>`
            : ''
        }
        <div class="post-footer">
          <button class="btn btn-ghost btn-sm like-btn" data-id="${p.id}">
            ${liked ? '&#9829;' : '&#9825;'} ${p.likes.length}
          </button>
          <span class="muted" style="font-size:0.85rem;align-self:center">${p.comments.length} comments</span>
        </div>
        <div class="comments-box">
          ${p.comments
            .map(
              (c) => `
            <div class="comment-item">
              <strong>${escapeHtml(c.author?.displayName || 'User')}:</strong> ${escapeHtml(c.text)}
            </div>`
            )
            .join('')}
          <form class="comment-form" data-id="${p.id}">
            <input type="text" placeholder="Write a comment..." required />
            <button type="submit" class="btn btn-ghost btn-sm">Reply</button>
          </form>
        </div>
      </article>
    `;
    })
    .join('');

  $$('.like-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api(`/api/posts/${btn.dataset.id}/like`, {
          method: 'POST',
          body: JSON.stringify({ userId: state.currentUser.id })
        });
        loadFeed();
      } catch (err) {
        showToast(err.message);
        btn.disabled = false;
      }
    });
  });

  $$('.delete-post-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api(`/api/posts/${btn.dataset.id}`, {
          method: 'DELETE',
          body: JSON.stringify({ userId: state.currentUser.id })
        });
        showToast('Post deleted');
        loadFeed();
      } catch (err) {
        showToast(err.message);
        btn.disabled = false;
      }
    });
  });

  $$('.comment-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = form.querySelector('input');
      const submitBtn = form.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      try {
        await api(`/api/posts/${form.dataset.id}/comment`, {
          method: 'POST',
          body: JSON.stringify({ authorId: state.currentUser.id, text: input.value })
        });
        loadFeed();
      } catch (err) {
        showToast(err.message);
        submitBtn.disabled = false;
      }
    });
  });
}

$('#post-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedFile) {
    showToast('Please select a photo or video to post.');
    return;
  }
  const submitBtn = e.target.querySelector('button[type="submit"]');
  const origText = submitBtn.textContent;
  submitBtn.disabled = true;
  submitBtn.textContent = 'Uploading...';
  try {
    const uploaded = await uploadSelectedMedia();
    await api('/api/posts', {
      method: 'POST',
      body: JSON.stringify({
        authorId: state.currentUser.id,
        content: $('#post-content').value,
        mediaUrl: uploaded?.mediaUrl || null,
        mediaType: uploaded?.mediaType || null
      })
    });
    $('#post-content').value = '';
    clearComposerMedia();
    $('#post-modal').classList.add('hidden');
    showToast('Posted to your circle');
    loadFeed();
    refreshBadge();
  } catch (err) {
    showToast(err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = origText;
  }
});

$('#share-spot-btn').addEventListener('click', async () => {
  if (!state.selectedFile) {
    showToast('Please select a photo or video to share as a Spot.');
    return;
  }
  const btn = $('#share-spot-btn');
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Uploading...';
  try {
    const uploaded = await uploadSelectedMedia();
    await api('/api/spots', {
      method: 'POST',
      body: JSON.stringify({
        authorId: state.currentUser.id,
        mediaUrl: uploaded.mediaUrl,
        mediaType: uploaded.mediaType,
        caption: $('#post-content').value
      })
    });
    $('#post-content').value = '';
    clearComposerMedia();
    $('#post-modal').classList.add('hidden');
    showToast('Shared as 24h Spot!');
    loadFeed();
    refreshBadge();
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
});

// Connections
async function loadConnections() {
  if (!state.currentUser) return;
  let data;
  try {
    data = await api(`/api/connections?userId=${state.currentUser.id}`);
  } catch (err) {
    showToast(err.message);
    return;
  }
  refreshBadge();

  const incEl = $('#incoming-list');
  incEl.innerHTML = data.incoming.length
    ? data.incoming
        .map(
          (r) => `
      <div class="card request-row">
        <div class="user-card-top">
          ${avatarHtml(r.fromUser)}
          <div>
            <div style="font-weight:600">${escapeHtml(r.fromUser.displayName)} <span class="muted">@${escapeHtml(r.fromUser.username)}</span></div>
            <div class="muted" style="font-size:0.82rem">Wants your permission to connect</div>
            ${r.note ? `<div class="request-note">"${escapeHtml(r.note)}"</div>` : ''}
          </div>
        </div>
        <div class="user-card-actions">
          <button class="btn btn-success btn-sm respond-btn" data-id="${r.id}" data-action="accept">Accept</button>
          <button class="btn btn-danger btn-sm respond-btn" data-id="${r.id}" data-action="decline">Decline</button>
        </div>
      </div>`
        )
        .join('')
    : '<div class="card muted">No incoming permission requests.</div>';

  const outEl = $('#outgoing-list');
  outEl.innerHTML = data.outgoing.length
    ? data.outgoing
        .map(
          (r) => `
      <div class="card request-row">
        <div class="user-card-top">
          ${avatarHtml(r.toUser)}
          <div>
            <div style="font-weight:600">${escapeHtml(r.toUser.displayName)} <span class="muted">@${escapeHtml(r.toUser.username)}</span></div>
            <div class="muted" style="font-size:0.82rem">Waiting for their permission</div>
          </div>
        </div>
        <button class="btn btn-ghost btn-sm cancel-req-btn" data-id="${r.id}">Cancel Request</button>
      </div>`
        )
        .join('')
    : '<div class="card muted">No outgoing pending requests.</div>';

  const connEl = $('#connected-list');
  connEl.innerHTML = data.connected.length
    ? data.connected
        .map(
          (u) => `
      <div class="card user-card">
        <div class="user-card-top">
          ${avatarHtml(u)}
          <div>
            <div style="font-weight:600">${escapeHtml(u.displayName)}</div>
            <div class="muted" style="font-size:0.8rem">@${escapeHtml(u.username)}</div>
            <p class="muted" style="font-size:0.82rem;margin-top:0.35rem">${escapeHtml(u.bio)}</p>
          </div>
        </div>
        <div class="user-card-actions">
          <button class="btn btn-primary btn-sm msg-user-btn" data-id="${u.id}">Message</button>
          <button class="btn btn-ghost btn-sm remove-conn-btn" data-id="${u.id}">Disconnect</button>
        </div>
      </div>`
        )
        .join('')
    : '<div class="card muted">You have no connections yet. Visit Discover to send requests.</div>';

  $$('.respond-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api('/api/connections/respond', {
          method: 'POST',
          body: JSON.stringify({
            requestId: btn.dataset.id,
            userId: state.currentUser.id,
            action: btn.dataset.action
          })
        });
        showToast(btn.dataset.action === 'accept' ? 'Connection approved!' : 'Request declined');
        loadConnections();
      } catch (err) {
        showToast(err.message);
        btn.disabled = false;
      }
    });
  });

  $$('.cancel-req-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api('/api/connections/cancel', {
          method: 'POST',
          body: JSON.stringify({ requestId: btn.dataset.id, userId: state.currentUser.id })
        });
        showToast('Request cancelled');
        loadConnections();
      } catch (err) {
        showToast(err.message);
        btn.disabled = false;
      }
    });
  });

  $$('.remove-conn-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api('/api/connections/remove', {
          method: 'POST',
          body: JSON.stringify({ userId: state.currentUser.id, otherUserId: btn.dataset.id })
        });
        if (state.activeChatUser === btn.dataset.id) state.activeChatUser = null;
        showToast('Disconnected');
        loadConnections();
      } catch (err) {
        showToast(err.message);
        btn.disabled = false;
      }
    });
  });

  $$('.msg-user-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeChatUser = btn.dataset.id;
      switchView('messages');
    });
  });
}

// Discover
async function loadDiscover() {
  if (!state.currentUser) return;
  const q = $('#discover-search').value;
  let users;
  try {
    users = await api(
      `/api/users?q=${encodeURIComponent(q)}&currentUserId=${state.currentUser.id}`
    );
  } catch (err) {
    $('#discover-list').innerHTML = `<div class="card muted">${escapeHtml(err.message)}</div>`;
    return;
  }
  const others = users.filter((u) => u.id !== state.currentUser.id);

  const list = $('#discover-list');
  if (!others.length) {
    list.innerHTML = '<div class="card muted">No matching users found.</div>';
    return;
  }

  list.innerHTML = others
    .map((u) => {
      const rel = u.relationship.status;
      let actionHtml = '';
      if (rel === 'connected') {
        actionHtml = `<span class="tag-pill" style="background:#dcfce7;color:#166534">Connected</span>`;
      } else if (rel === 'self_paired') {
        actionHtml = `<span class="tag-pill">You are already paired</span>`;
      } else if (rel === 'target_paired') {
        actionHtml = `<span class="tag-pill">Already paired</span>`;
      } else if (rel === 'pending_sent') {
        actionHtml = `<span class="tag-pill">Request Sent (Pending)</span>`;
      } else if (rel === 'pending_received') {
        actionHtml = `<button class="btn btn-success btn-sm goto-conn-btn">Needs Your Approval</button>`;
      } else {
        actionHtml = `<button class="btn btn-primary btn-sm req-conn-btn" data-id="${u.id}" data-name="${escapeHtml(u.displayName)}">Request Connection</button>`;
      }

      return `
      <div class="card user-card">
        <div class="user-card-top">
          ${avatarHtml(u)}
          <div>
            <div style="font-weight:600">${escapeHtml(u.displayName)}</div>
            <div class="muted" style="font-size:0.8rem">@${escapeHtml(u.username)}</div>
            <p class="muted" style="font-size:0.82rem;margin-top:0.35rem">${escapeHtml(u.bio)}</p>
          </div>
        </div>
        <div class="user-card-actions">${actionHtml}</div>
      </div>`;
    })
    .join('');

  $$('.req-conn-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.pendingRequestTarget = btn.dataset.id;
      $('#modal-target-label').textContent = `Send a connection request to ${btn.dataset.name}. They must approve before you connect.`;
      $('#request-note').value = '';
      $('#request-modal').classList.remove('hidden');
    });
  });

  $$('.goto-conn-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchView('connections'));
  });
}

$('#discover-search').addEventListener('input', () => loadDiscover());

$('#modal-cancel').addEventListener('click', () => {
  $('#request-modal').classList.add('hidden');
});

$('#request-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/connections/request', {
      method: 'POST',
      body: JSON.stringify({
        fromId: state.currentUser.id,
        toId: state.pendingRequestTarget,
        note: $('#request-note').value
      })
    });
    $('#request-modal').classList.add('hidden');
    showToast('Connection request sent!');
    loadDiscover();
  } catch (err) {
    showToast(err.message);
  }
});

// Messages
async function loadMessagesView(forceScroll = false) {
  if (!state.currentUser) return;
  let data;
  try {
    data = await api(`/api/connections?userId=${state.currentUser.id}`);
  } catch (err) {
    console.warn('loadMessagesView error:', err.message);
    return;
  }
  const threadsEl = $('#chat-threads');

  if (!data.connected.length) {
    state.lastMessagesSig = '';
    threadsEl.innerHTML = '<div class="muted" style="padding:0.75rem;font-size:0.85rem">No connections yet.</div>';
    $('#chat-header').textContent = 'Connect with someone to start messaging';
    $('#chat-messages').innerHTML = '';
    $('#chat-form').classList.add('hidden');
    return;
  }

  if (!state.activeChatUser || !data.connected.some((u) => u.id === state.activeChatUser)) {
    state.activeChatUser = data.connected[0].id;
    state.lastMessagesSig = '';
  }

  threadsEl.innerHTML = data.connected
    .map(
      (u) => `
    <button class="thread-item ${u.id === state.activeChatUser ? 'active' : ''}" data-id="${u.id}">
      ${avatarHtml(u)}
      <div>
        <div style="font-weight:600;font-size:0.88rem">${escapeHtml(u.displayName)}</div>
        <div class="muted" style="font-size:0.75rem">@${escapeHtml(u.username)}</div>
      </div>
    </button>`
    )
    .join('');

  $$('.thread-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeChatUser = btn.dataset.id;
      state.lastMessagesSig = '';
      loadMessagesView(true);
    });
  });

  const activeUser = data.connected.find((u) => u.id === state.activeChatUser);
  $('#chat-header').textContent = `Chat with ${activeUser.displayName}`;
  $('#chat-form').classList.remove('hidden');

  let msgs;
  try {
    msgs = await api(
      `/api/messages?userId=${state.currentUser.id}&otherUserId=${state.activeChatUser}`
    );
  } catch (err) {
    console.warn('loadMessages error:', err.message);
    return;
  }

  const sig = `${state.activeChatUser}:${msgs.length}:${msgs[msgs.length - 1]?.id || ''}`;
  if (!forceScroll && sig === state.lastMessagesSig) return;

  const msgEl = $('#chat-messages');
  const nearBottom = msgEl.scrollHeight - msgEl.scrollTop - msgEl.clientHeight < 80;
  state.lastMessagesSig = sig;
  msgEl.innerHTML = msgs.length
    ? msgs
        .map(
          (m) => `
      <div class="msg-bubble ${m.fromId === state.currentUser.id ? 'msg-mine' : 'msg-theirs'}">
        ${escapeHtml(m.text)}
      </div>`
        )
        .join('')
    : '<div class="muted">No messages yet. Say hello!</div>';
  if (forceScroll || nearBottom) {
    msgEl.scrollTop = msgEl.scrollHeight;
  }
}

$('#chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#chat-input');
  const submitBtn = e.target.querySelector('button[type="submit"]');
  if (!input.value.trim()) return;
  submitBtn.disabled = true;
  try {
    await api('/api/messages', {
      method: 'POST',
      body: JSON.stringify({
        fromId: state.currentUser.id,
        toId: state.activeChatUser,
        text: input.value
      })
    });
    input.value = '';
    loadMessagesView(true);
  } catch (err) {
    showToast(err.message);
  } finally {
    submitBtn.disabled = false;
  }
});

// Profile (Instagram-style)
async function loadProfile() {
  if (!state.currentUser) return;
  const user = state.currentUser;
  let posts, conns;
  try {
    [posts, conns] = await Promise.all([
      api(`/api/posts?userId=${user.id}`),
      api(`/api/connections?userId=${user.id}`)
    ]);
  } catch (err) {
    $('#profile-header').innerHTML = `<div class="muted">${escapeHtml(err.message)}</div>`;
    return;
  }
  const myPosts = posts.filter((p) => p.authorId === user.id);

  $('#profile-header').innerHTML = `
    ${avatarHtml(user)}
    <div style="flex:1;">
      <div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">
        <h2 style="font-size:1.3rem;">${escapeHtml(user.displayName)}</h2>
        <span class="muted">@${escapeHtml(user.username)}</span>
        <button id="open-edit-profile" class="btn btn-ghost btn-sm">Edit Profile</button>
      </div>
      <div class="profile-stats">
        <span><strong>${myPosts.length}</strong> posts</span>
        <span><strong>${conns.connected.length}</strong> ${conns.connected.length === 1 ? 'partner' : 'partners'}</span>
        <span>${user.isPrivate ? '&#128274; Private' : '&#127760; Public'}</span>
      </div>
      <p class="muted">${escapeHtml(user.bio || 'No bio yet.')}</p>
    </div>
  `;

  $('#open-edit-profile').addEventListener('click', () => {
    $('#edit-displayname').value = user.displayName;
    $('#edit-bio').value = user.bio || '';
    $('#profile-edit-form').classList.remove('hidden');
  });

  const grid = $('#profile-grid');
  grid.innerHTML = myPosts.length
    ? myPosts
        .map((p) => {
          if (p.mediaUrl) {
            return `<div class="ig-tile">${
              p.mediaType === 'video'
                ? `<video src="${escapeHtml(p.mediaUrl)}" controls playsinline></video>`
                : `<img src="${escapeHtml(p.mediaUrl)}" alt="Post" />`
            }</div>`;
          }
          return `<div class="ig-tile"><div class="ig-tile-text">${escapeHtml(p.content)}</div></div>`;
        })
        .join('')
    : '<div class="muted" style="grid-column:1/-1;text-align:center;padding:2rem;">No posts yet. Share your first photo or video!</div>';
}

$('#cancel-edit-profile').addEventListener('click', () => {
  $('#profile-edit-form').classList.add('hidden');
});

$('#profile-edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    let avatarUrl = state.currentUser.avatarUrl || '';
    const avatarFile = $('#edit-avatar-input').files[0];
    if (avatarFile) {
      const uploaded = await uploadMediaFile(avatarFile);
      avatarUrl = uploaded.mediaUrl;
    }

    const updated = await api('/api/users/profile', {
      method: 'POST',
      body: JSON.stringify({
        userId: state.currentUser.id,
        displayName: $('#edit-displayname').value,
        bio: $('#edit-bio').value,
        avatarUrl
      })
    });
    state.currentUser = updated;
    localStorage.setItem('knot_user', JSON.stringify(updated));
    $('#edit-avatar-input').value = '';
    $('#profile-edit-form').classList.add('hidden');
    $('#topbar-user-btn').textContent = (updated.displayName || updated.username).toUpperCase();
    showToast('Profile updated');
    loadProfile();
  } catch (err) {
    showToast(err.message);
  }
});

async function loadSpaces() {
  if (!state.currentUser) return;
  let posts, conns;
  try {
    [posts, conns] = await Promise.all([
      api(`/api/posts?userId=${state.currentUser.id}`),
      api(`/api/connections?userId=${state.currentUser.id}`)
    ]);
  } catch (err) {
    $('#spaces-grid').innerHTML = `<div class="card muted" style="grid-column:1/-1;text-align:center;">${escapeHtml(err.message)}</div>`;
    return;
  }
  const partnerId = conns.connected[0]?.id;
  const memories = posts.filter(
    (p) => p.mediaUrl && (p.authorId === state.currentUser.id || (partnerId && p.authorId === partnerId))
  );

  const grid = $('#spaces-grid');
  grid.innerHTML = memories.length
    ? memories
        .map(
          (p) => `
      <div class="ig-tile" title="${escapeHtml(p.content || p.author.displayName)}">
        ${
          p.mediaType === 'video'
            ? `<video src="${escapeHtml(p.mediaUrl)}" controls playsinline></video>`
            : `<img src="${escapeHtml(p.mediaUrl)}" alt="Memory" />`
        }
      </div>`
        )
        .join('')
    : '<div class="card muted" style="grid-column:1/-1;text-align:center;padding:2.5rem;">No shared memories yet. Post a photo or video to build your Space together!</div>';
}

// Timeline, Gratitude & Journey
async function loadTimeline() {
  if (!state.currentUser) return;
  let extras, posts, conns;
  try {
    [extras, posts, conns] = await Promise.all([
      api(`/api/extras?userId=${state.currentUser.id}`),
      api(`/api/posts?userId=${state.currentUser.id}`),
      api(`/api/connections?userId=${state.currentUser.id}`)
    ]);
  } catch (err) {
    $('#timeline-list').innerHTML = `<div class="card muted">${escapeHtml(err.message)}</div>`;
    return;
  }
  const partnerId = conns.connected[0]?.id;
  const isMineOrPartner = (id) => id === state.currentUser.id || (partnerId && id === partnerId);

  const items = [
    ...extras.milestones.map((m) => ({
      kind: 'milestone',
      ts: new Date(m.date || m.createdAt).getTime(),
      dateLabel: m.date || m.createdAt.slice(0, 10),
      data: m
    })),
    ...posts
      .filter((p) => isMineOrPartner(p.authorId))
      .map((p) => ({
        kind: 'post',
        ts: new Date(p.createdAt).getTime(),
        dateLabel: new Date(p.createdAt).toLocaleString(),
        data: p
      })),
    ...extras.gratitudes.map((g) => ({
      kind: 'gratitude',
      ts: new Date(g.createdAt).getTime(),
      dateLabel: new Date(g.createdAt).toLocaleString(),
      data: g
    }))
  ].sort((a, b) => a.ts - b.ts);

  const el = $('#timeline-list');
  if (!items.length) {
    el.innerHTML = '<div class="card muted">No memories yet. Add a milestone, photo, or gratitude note!</div>';
    return;
  }

  el.innerHTML = items
    .map((item) => {
      if (item.kind === 'milestone') {
        const m = item.data;
        return `
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.35rem;">
            <strong>&#127881; ${escapeHtml(m.title)}</strong>
            <span class="tag-pill">${escapeHtml(item.dateLabel)}</span>
          </div>
          ${m.note ? `<p class="muted">${escapeHtml(m.note)}</p>` : ''}
        </div>`;
      }
      if (item.kind === 'gratitude') {
        const g = item.data;
        return `
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.4rem;">
            <strong>&#10024; ${escapeHtml(g.author?.displayName || 'User')}</strong>
            <span class="tag-pill">${escapeHtml(item.dateLabel)}</span>
          </div>
          <p>${escapeHtml(g.text)}</p>
        </div>`;
      }
      const p = item.data;
      return `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;">
          <strong>&#128247; ${escapeHtml(p.author?.displayName || 'User')}</strong>
          <span class="tag-pill">${escapeHtml(item.dateLabel)}</span>
        </div>
        ${p.content ? `<p style="margin-bottom:0.6rem;">${escapeHtml(p.content)}</p>` : ''}
        ${
          p.mediaUrl
            ? `<div class="post-media">${
                p.mediaType === 'video'
                  ? `<video src="${escapeHtml(p.mediaUrl)}" controls playsinline></video>`
                  : `<img src="${escapeHtml(p.mediaUrl)}" alt="Timeline memory" />`
              }</div>`
            : ''
        }
      </div>`;
    })
    .join('');
}

$('#milestone-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/milestones', {
      method: 'POST',
      body: JSON.stringify({
        userId: state.currentUser.id,
        title: $('#milestone-title').value,
        date: $('#milestone-date').value,
        note: $('#milestone-note').value
      })
    });
    $('#milestone-title').value = '';
    $('#milestone-note').value = '';
    showToast('Milestone added!');
    loadTimeline();
  } catch (err) {
    showToast(err.message);
  }
});

async function loadGratitude() {
  if (!state.currentUser) return;
  let data;
  try {
    data = await api(`/api/extras?userId=${state.currentUser.id}`);
  } catch (err) {
    $('#gratitude-list').innerHTML = `<div class="card muted">${escapeHtml(err.message)}</div>`;
    return;
  }
  const { gratitudes } = data;
  const el = $('#gratitude-list');
  el.innerHTML = gratitudes.length
    ? gratitudes
        .map(
          (g) => `
      <div class="card">
        <div style="display:flex;align-items:center;gap:0.65rem;margin-bottom:0.5rem;">
          ${avatarHtml(g.author)}
          <div>
            <div style="font-weight:600;font-size:0.9rem">${escapeHtml(g.author?.displayName || 'User')}</div>
            <div class="muted" style="font-size:0.75rem">${timeAgo(g.createdAt)}</div>
          </div>
        </div>
        <p>${escapeHtml(g.text)}</p>
      </div>`
        )
        .join('')
    : '<div class="card muted">No gratitude notes yet. Share one above!</div>';
}

$('#gratitude-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/gratitude', {
      method: 'POST',
      body: JSON.stringify({
        userId: state.currentUser.id,
        text: $('#gratitude-text').value
      })
    });
    $('#gratitude-text').value = '';
    showToast('Gratitude shared!');
    loadGratitude();
  } catch (err) {
    showToast(err.message);
  }
});

async function loadJourney() {
  if (!state.currentUser) return;
  let data;
  try {
    data = await api(`/api/extras?userId=${state.currentUser.id}`);
  } catch (err) {
    $('#journey-stats').innerHTML = `<div class="card muted">${escapeHtml(err.message)}</div>`;
    return;
  }
  const { journey } = data;
  const stats = [
    { label: 'Days Paired', value: journey.daysConnected },
    { label: 'Posts Shared', value: journey.postsCount },
    { label: 'Spots Shared', value: journey.spotsCount },
    { label: 'Milestones', value: journey.milestonesCount },
    { label: 'Gratitude Notes', value: journey.gratitudesCount }
  ];
  $('#journey-stats').innerHTML = stats
    .map(
      (s) => `
    <div class="card" style="text-align:center;">
      <div style="font-size:2rem;font-weight:700;color:var(--primary);">${s.value}</div>
      <div class="muted" style="font-size:0.85rem;margin-top:0.25rem;">${s.label}</div>
    </div>`
    )
    .join('');
}

$('#lightbox-close').addEventListener('click', () => {
  $('#lightbox-body').innerHTML = '';
  $('#media-lightbox').classList.add('hidden');
});

document.addEventListener('click', (e) => {
  const tile = e.target.closest('.ig-tile');
  if (!tile) return;
  const img = tile.querySelector('img');
  const vid = tile.querySelector('video');
  if (!img && !vid) return;
  $('#lightbox-body').innerHTML = vid
    ? `<video src="${escapeHtml(vid.src)}" controls autoplay playsinline></video>`
    : `<img src="${escapeHtml(img.src)}" alt="Memory" />`;
  $('#media-lightbox').classList.remove('hidden');
});

// Boot
async function initGoogleAuth() {
  try {
    const { googleClientId } = await api('/api/auth/config');
    if (!googleClientId) {
      $('#google-setup-hint').classList.remove('hidden');
      return;
    }
    let retries = 0;
    const renderBtn = () => {
      if (!window.google?.accounts?.id) {
        if (++retries > 25) return;
        setTimeout(renderBtn, 200);
        return;
      }
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: async (response) => {
          try {
            const user = await api('/api/auth/google', {
              method: 'POST',
              body: JSON.stringify({ credential: response.credential })
            });
            enterApp(user);
          } catch (err) {
            $('#auth-error').textContent = err.message;
            $('#auth-error').classList.remove('hidden');
          }
        }
      });
      window.google.accounts.id.renderButton($('#google-btn-container'), {
        theme: 'outline',
        size: 'large',
        width: 340
      });
    };
    renderBtn();
  } catch {
    // Ignore config fetch errors
  }
}

(function init() {
  const savedTheme = localStorage.getItem('knot_theme') || 'dark';
  document.documentElement.setAttribute('data-theme', savedTheme);
  const toggleBtn = $('#theme-toggle-btn');
  const syncThemeIcon = (theme) => {
    if (toggleBtn) toggleBtn.innerHTML = theme === 'dark' ? '&#9788;' : '&#9790;';
  };
  syncThemeIcon(savedTheme);
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'dark';
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('knot_theme', next);
      syncThemeIcon(next);
    });
  }

  initGoogleAuth();
  setInterval(() => {
    if (!state.currentUser) return;
    refreshBadge();
    if (state.currentView === 'messages' && state.activeChatUser) {
      loadMessagesView();
    }
  }, 5000);
  const saved = localStorage.getItem('knot_user');
  if (saved) {
    try {
      enterApp(JSON.parse(saved));
    } catch {
      localStorage.removeItem('knot_user');
    }
  }
})();
