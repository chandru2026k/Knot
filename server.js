const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { OAuth2Client } = require('google-auth-library');
const { MongoClient } = require('mongodb');

const app = express();
const PORT = process.env.PORT || 3000;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const MONGODB_URI = process.env.MONGODB_URI || '';
const googleClient = GOOGLE_CLIENT_ID ? new OAuth2Client(GOOGLE_CLIENT_ID) : null;
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 } // 15MB max (fits MongoDB 16MB BSON limit)
});
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const EMPTY_DB = {
  users: [],
  connections: [],
  requests: [],
  posts: [],
  messages: [],
  spots: [],
  streakSnaps: [],
  milestones: [],
  gratitudes: [],
  streaks: {}
};

let mongoCollection = null;
let mongoMediaCollection = null;
let dbCache = null;

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(EMPTY_DB, null, 2));
  }
}

async function initDb() {
  if (MONGODB_URI) {
    const client = new MongoClient(MONGODB_URI, {
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000
    });
    await client.connect();
    mongoCollection = client.db('knot').collection('state');
    mongoMediaCollection = client.db('knot').collection('media');
    const doc = await mongoCollection.findOne({ _id: 'main' });
    if (doc) {
      const { _id, ...rest } = doc;
      dbCache = { ...EMPTY_DB, ...rest };
    } else {
      dbCache = JSON.parse(JSON.stringify(EMPTY_DB));
      await mongoCollection.insertOne({ _id: 'main', ...dbCache });
    }
    console.log('Connected to MongoDB Atlas');
  } else {
    ensureDb();
  }
}

function readDb() {
  if (mongoCollection && dbCache) return dbCache;
  ensureDb();
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return { ...EMPTY_DB, ...parsed };
  } catch (err) {
    console.error('Failed to read db.json, resetting to empty structure:', err.message);
    return JSON.parse(JSON.stringify(EMPTY_DB));
  }
}

function writeDb(db) {
  if (mongoCollection) {
    dbCache = db;
    const { _id, ...payload } = db;
    mongoCollection
      .updateOne({ _id: 'main' }, { $set: payload }, { upsert: true })
      .catch((err) => console.error('MongoDB write error:', err));
    return;
  }
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function sanitizeUser(u) {
  if (!u) return null;
  const { passwordHash, googleId, ...safe } = u;
  return safe;
}

function areConnected(db, userA, userB) {
  if (userA === userB) return true;
  return db.connections.some(
    (c) => c.users.includes(userA) && c.users.includes(userB)
  );
}

function isPaired(db, userId) {
  return db.connections.some((c) => c.users.includes(userId));
}

function updateStreak(db, userId) {
  const conn = db.connections.find((c) => c.users.includes(userId));
  if (!conn) return;
  if (!db.streaks) db.streaks = {};
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

  const s = db.streaks[conn.id] || { count: 0, lastDate: null, sharedToday: {} };
  if (s.lastDate && s.lastDate !== today && s.lastDate !== yesterday) {
    s.count = 0;
  }
  if (!s.sharedToday || s.lastSharedDay !== today) {
    s.sharedToday = {};
    s.lastSharedDay = today;
  }
  s.sharedToday[userId] = true;

  const bothShared = conn.users.every((id) => s.sharedToday[id]);
  if (bothShared && s.lastDate !== today) {
    s.count = s.lastDate === yesterday ? s.count + 1 : 1;
    s.lastDate = today;
  }
  db.streaks[conn.id] = s;
}

function getRelationship(db, currentUserId, targetUserId) {
  if (currentUserId === targetUserId) return { status: 'self' };
  if (areConnected(db, currentUserId, targetUserId)) {
    return { status: 'connected' };
  }
  if (isPaired(db, currentUserId)) {
    return { status: 'self_paired' };
  }
  if (isPaired(db, targetUserId)) {
    return { status: 'target_paired' };
  }
  const sent = db.requests.find(
    (r) => r.fromId === currentUserId && r.toId === targetUserId && r.status === 'pending'
  );
  if (sent) return { status: 'pending_sent', requestId: sent.id };

  const received = db.requests.find(
    (r) => r.fromId === targetUserId && r.toId === currentUserId && r.status === 'pending'
  );
  if (received) return { status: 'pending_received', requestId: received.id };

  return { status: 'none' };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, key] = stored.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(Buffer.from(key, 'hex'), derived);
}

// Health & Connectivity Check
app.get('/api/health', (req, res) => {
  const db = readDb();
  res.json({
    ok: true,
    storage: mongoCollection ? 'mongodb' : 'local',
    usersCount: (db.users || []).length,
    postsCount: (db.posts || []).length,
    timestamp: new Date().toISOString()
  });
});

// Auth
app.post('/api/auth/register', (req, res) => {
  const { email, username, displayName, password, bio, avatarColor } = req.body;
  if (!email || !username || !displayName || !password) {
    return res.status(400).json({ error: 'Email, username, display name, and password are required.' });
  }
  const cleanEmail = email.trim().toLowerCase();
  const cleanUsername = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (!cleanUsername) {
    return res.status(400).json({ error: 'Username must contain letters or numbers.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  const db = readDb();
  if (db.users.some((u) => u.email && u.email.toLowerCase() === cleanEmail)) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }
  if (db.users.some((u) => u.username === cleanUsername)) {
    return res.status(409).json({ error: 'Username is already taken.' });
  }
  const colors = ['#6366f1', '#0ea5e9', '#ec4899', '#10b981', '#f59e0b', '#8b5cf6'];
  const newUser = {
    id: 'u_' + crypto.randomUUID().slice(0, 8),
    email: cleanEmail,
    username: cleanUsername,
    displayName: displayName.trim(),
    passwordHash: hashPassword(password),
    bio: (bio || '').trim() || 'New to Knot.',
    avatarColor: avatarColor || colors[Math.floor(Math.random() * colors.length)],
    isPrivate: false,
    createdAt: new Date().toISOString()
  };
  db.users.push(newUser);
  writeDb(db);
  const { passwordHash, ...safeUser } = newUser;
  res.status(201).json(safeUser);
});

app.post('/api/auth/login', (req, res) => {
  const { identifier, password } = req.body;
  if (!identifier || !password) {
    return res.status(400).json({ error: 'Email/username and password are required.' });
  }
  const q = identifier.trim().toLowerCase();
  const db = readDb();
  const user = db.users.find(
    (u) => u.username === q || (u.email && u.email.toLowerCase() === q)
  );
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: 'Invalid email/username or password.' });
  }
  const { passwordHash, ...safeUser } = user;
  res.json(safeUser);
});

app.get('/api/auth/config', (req, res) => {
  res.json({ googleClientId: GOOGLE_CLIENT_ID || null });
});

app.post('/api/auth/google', async (req, res) => {
  const { credential } = req.body;
  if (!googleClient || !GOOGLE_CLIENT_ID) {
    return res.status(503).json({ error: 'Google Sign-In is not configured on the server (missing GOOGLE_CLIENT_ID).' });
  }
  if (!credential) {
    return res.status(400).json({ error: 'Missing Google credential token.' });
  }

  try {
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: GOOGLE_CLIENT_ID
    });
    const payload = ticket.getPayload();
    const { sub: googleId, email, name, picture } = payload;

    const db = readDb();
    let user = db.users.find((u) => u.googleId === googleId || (email && u.email === email));

    if (!user) {
      const baseUsername = (email ? email.split('@')[0] : name || 'user')
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '') || 'user';
      let username = baseUsername;
      let suffix = 1;
      while (db.users.some((u) => u.username === username)) {
        username = `${baseUsername}${suffix++}`;
      }

      const colors = ['#6366f1', '#0ea5e9', '#ec4899', '#10b981', '#f59e0b', '#8b5cf6'];
      user = {
        id: 'u_' + crypto.randomUUID().slice(0, 8),
        googleId,
        email: email || '',
        username,
        displayName: name || username,
        bio: 'Joined via Google.',
        avatarColor: colors[Math.floor(Math.random() * colors.length)],
        avatarUrl: picture || '',
        createdAt: new Date().toISOString()
      };
      db.users.push(user);
      writeDb(db);
    } else if (picture && user.avatarUrl !== picture) {
      user.avatarUrl = picture;
      writeDb(db);
    }

    res.json(sanitizeUser(user));
  } catch (err) {
    res.status(401).json({ error: 'Invalid Google token.' });
  }
});

// Users & Discovery
app.get('/api/users', (req, res) => {
  const { q = '', currentUserId } = req.query;
  const db = readDb();
  const query = q.trim().toLowerCase();
  const users = db.users
    .filter((u) => {
      if (!query) return true;
      return (
        u.username.toLowerCase().includes(query) ||
        u.displayName.toLowerCase().includes(query)
      );
    })
    .map((u) => ({
      ...sanitizeUser(u),
      relationship: currentUserId ? getRelationship(db, currentUserId, u.id) : { status: 'none' }
    }));
  res.json(users);
});

// Connections & Permission Requests
app.get('/api/connections', (req, res) => {
  const { userId } = req.query;
  if (!userId) return res.status(400).json({ error: 'userId is required.' });
  const db = readDb();

  const connectedIds = db.connections
    .filter((c) => c.users.includes(userId))
    .map((c) => c.users.find((id) => id !== userId));

  const connected = db.users
    .filter((u) => connectedIds.includes(u.id))
    .map(sanitizeUser);

  const incoming = db.requests
    .filter((r) => r.toId === userId && r.status === 'pending')
    .map((r) => ({
      ...r,
      fromUser: sanitizeUser(db.users.find((u) => u.id === r.fromId))
    }))
    .filter((r) => r.fromUser);

  const outgoing = db.requests
    .filter((r) => r.fromId === userId && r.status === 'pending')
    .map((r) => ({
      ...r,
      toUser: sanitizeUser(db.users.find((u) => u.id === r.toId))
    }))
    .filter((r) => r.toUser);

  res.json({ connected, incoming, outgoing });
});

app.post('/api/connections/request', (req, res) => {
  const { fromId, toId, note = '' } = req.body;
  if (!fromId || !toId) return res.status(400).json({ error: 'fromId and toId are required.' });
  if (fromId === toId) return res.status(400).json({ error: 'Cannot connect with yourself.' });

  const db = readDb();
  if (areConnected(db, fromId, toId)) {
    return res.status(400).json({ error: 'Already connected.' });
  }
  if (isPaired(db, fromId)) {
    return res.status(400).json({ error: 'You are already paired with a connection. Disconnect first to connect with someone else.' });
  }
  if (isPaired(db, toId)) {
    return res.status(400).json({ error: 'This user is already paired with someone else.' });
  }

  const existing = db.requests.find(
    (r) =>
      r.status === 'pending' &&
      ((r.fromId === fromId && r.toId === toId) || (r.fromId === toId && r.toId === fromId))
  );
  if (existing) {
    return res.status(400).json({ error: 'A connection request is already pending.' });
  }

  const newReq = {
    id: 'r_' + crypto.randomUUID().slice(0, 8),
    fromId,
    toId,
    note: note.trim(),
    status: 'pending',
    createdAt: new Date().toISOString()
  };
  db.requests.push(newReq);
  writeDb(db);
  res.status(201).json(newReq);
});

app.post('/api/connections/respond', (req, res) => {
  const { requestId, userId, action } = req.body;
  if (!requestId || !userId || !['accept', 'decline'].includes(action)) {
    return res.status(400).json({ error: 'Invalid request parameters.' });
  }

  const db = readDb();
  const reqIndex = db.requests.findIndex((r) => r.id === requestId && r.status === 'pending');
  if (reqIndex === -1) {
    return res.status(404).json({ error: 'Pending request not found.' });
  }

  const connReq = db.requests[reqIndex];
  if (connReq.toId !== userId) {
    return res.status(403).json({ error: 'Only the recipient can grant or decline permission.' });
  }

  if (action === 'accept') {
    if (isPaired(db, connReq.fromId) || isPaired(db, connReq.toId)) {
      return res.status(400).json({ error: 'One of you is already paired with another user.' });
    }
    connReq.status = 'accepted';
    if (!areConnected(db, connReq.fromId, connReq.toId)) {
      db.connections.push({
        id: 'c_' + crypto.randomUUID().slice(0, 8),
        users: [connReq.fromId, connReq.toId],
        createdAt: new Date().toISOString()
      });
    }
    // Cancel any other pending requests involving either paired user
    db.requests.forEach((r) => {
      if (
        r.id !== connReq.id &&
        r.status === 'pending' &&
        (r.fromId === connReq.fromId ||
          r.toId === connReq.fromId ||
          r.fromId === connReq.toId ||
          r.toId === connReq.toId)
      ) {
        r.status = 'cancelled';
      }
    });
  } else {
    connReq.status = 'declined';
  }

  writeDb(db);
  res.json({ status: connReq.status });
});

app.post('/api/connections/cancel', (req, res) => {
  const { requestId, userId } = req.body;
  const db = readDb();
  const connReq = db.requests.find((r) => r.id === requestId && r.status === 'pending');
  if (!connReq) return res.status(404).json({ error: 'Pending request not found.' });
  if (connReq.fromId !== userId) {
    return res.status(403).json({ error: 'Only the sender can cancel this request.' });
  }
  connReq.status = 'cancelled';
  writeDb(db);
  res.json({ status: 'cancelled' });
});

app.post('/api/connections/remove', (req, res) => {
  const { userId, otherUserId } = req.body;
  const db = readDb();
  db.connections = db.connections.filter(
    (c) => !(c.users.includes(userId) && c.users.includes(otherUserId))
  );
  writeDb(db);
  res.json({ removed: true });
});

app.post('/api/users/privacy', (req, res) => {
  const { userId, isPrivate } = req.body;
  if (!userId || typeof isPrivate !== 'boolean') {
    return res.status(400).json({ error: 'userId and boolean isPrivate are required.' });
  }
  const db = readDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  user.isPrivate = isPrivate;
  writeDb(db);
  res.json(sanitizeUser(user));
});

app.post('/api/users/profile', (req, res) => {
  const { userId, displayName, bio, avatarUrl } = req.body;
  if (!userId || !displayName || !displayName.trim()) {
    return res.status(400).json({ error: 'userId and displayName are required.' });
  }
  const db = readDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  user.displayName = displayName.trim();
  user.bio = (bio || '').trim();
  if (avatarUrl) user.avatarUrl = avatarUrl;
  writeDb(db);
  res.json(sanitizeUser(user));
});

// Posts (Private: self + partner only; Public: visible to all Public users + partner)
app.get('/api/posts', (req, res) => {
  const { userId } = req.query;
  if (!userId) return res.status(400).json({ error: 'userId is required.' });
  const db = readDb();
  const viewer = db.users.find((u) => u.id === userId);
  if (!viewer) return res.status(404).json({ error: 'User not found.' });

  const visiblePosts = db.posts
    .filter((p) => {
      if (areConnected(db, userId, p.authorId)) return true;
      const author = db.users.find((u) => u.id === p.authorId);
      return author && !author.isPrivate && !viewer.isPrivate;
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((p) => ({
      ...p,
      author: sanitizeUser(db.users.find((u) => u.id === p.authorId)),
      comments: (p.comments || []).map((cm) => ({
        ...cm,
        author: sanitizeUser(db.users.find((u) => u.id === cm.authorId))
      }))
    }))
    .filter((p) => p.author);

  res.json(visiblePosts);
});

// Media Upload & Serving (persisted in MongoDB Atlas when MONGODB_URI is set)
app.post('/api/upload', upload.single('media'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
    const ext = path.extname(req.file.originalname) || '';
    const filename = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`;
    const isVideo = req.file.mimetype.startsWith('video/');

    if (mongoMediaCollection) {
      await mongoMediaCollection.insertOne({
        _id: filename,
        contentType: req.file.mimetype,
        data: req.file.buffer.toString('base64'),
        createdAt: new Date().toISOString()
      });
      return res.json({
        mediaUrl: `/api/media/${filename}`,
        mediaType: isVideo ? 'video' : 'image'
      });
    }

    fs.writeFileSync(path.join(UPLOADS_DIR, filename), req.file.buffer);
    res.json({
      mediaUrl: `/uploads/${filename}`,
      mediaType: isVideo ? 'video' : 'image'
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/media/:filename', async (req, res, next) => {
  try {
    if (!mongoMediaCollection) {
      const localPath = path.join(UPLOADS_DIR, path.basename(req.params.filename));
      if (fs.existsSync(localPath)) return res.sendFile(localPath);
      return res.status(404).json({ error: 'Media not found.' });
    }
    const doc = await mongoMediaCollection.findOne({ _id: req.params.filename });
    if (!doc) return res.status(404).json({ error: 'Media not found.' });
    res.setHeader('Content-Type', doc.contentType || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=31536000');
    res.send(Buffer.from(doc.data, 'base64'));
  } catch (err) {
    next(err);
  }
});

// Spots (24h disappearing)
app.get('/api/spots', (req, res) => {
  const { userId } = req.query;
  if (!userId) return res.status(400).json({ error: 'userId is required.' });
  const db = readDb();
  const viewer = db.users.find((u) => u.id === userId);
  if (!viewer) return res.status(404).json({ error: 'User not found.' });

  const now = Date.now();
  const spots = (db.spots || [])
    .filter((s) => new Date(s.expiresAt).getTime() > now)
    .filter((s) => {
      if (areConnected(db, userId, s.authorId)) return true;
      const author = db.users.find((u) => u.id === s.authorId);
      return author && !author.isPrivate && !viewer.isPrivate;
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((s) => ({
      ...s,
      author: sanitizeUser(db.users.find((u) => u.id === s.authorId))
    }))
    .filter((s) => s.author);

  res.json(spots);
});

app.post('/api/spots', (req, res) => {
  const { authorId, mediaUrl, mediaType, caption = '' } = req.body;
  if (!authorId || !mediaUrl) {
    return res.status(400).json({ error: 'authorId and mediaUrl are required.' });
  }
  const db = readDb();
  if (!db.spots) db.spots = [];
  const now = Date.now();
  const spot = {
    id: 's_' + crypto.randomUUID().slice(0, 8),
    authorId,
    mediaUrl,
    mediaType: mediaType || 'image',
    caption: caption.trim(),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 24 * 60 * 60 * 1000).toISOString()
  };
  db.spots.push(spot);
  updateStreak(db, authorId);
  writeDb(db);
  res.status(201).json(spot);
});

app.post('/api/posts', (req, res) => {
  const { authorId, content, tag, mediaUrl, mediaType } = req.body;
  if (!authorId || !mediaUrl) {
    return res.status(400).json({ error: 'A photo or video is required to post.' });
  }
  const db = readDb();
  const newPost = {
    id: 'p_' + crypto.randomUUID().slice(0, 8),
    authorId,
    content: (content || '').trim(),
    tag: (tag || 'General').trim(),
    mediaUrl: mediaUrl || null,
    mediaType: mediaType || null,
    likes: [],
    comments: [],
    createdAt: new Date().toISOString()
  };
  db.posts.push(newPost);
  updateStreak(db, authorId);
  writeDb(db);
  res.status(201).json(newPost);
});

app.delete('/api/posts/:id', (req, res) => {
  const { userId } = req.body;
  const db = readDb();
  const idx = db.posts.findIndex((p) => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Post not found.' });
  if (db.posts[idx].authorId !== userId) {
    return res.status(403).json({ error: 'You can only delete your own posts.' });
  }
  db.posts.splice(idx, 1);
  writeDb(db);
  res.json({ deleted: true });
});

function canViewPost(db, viewerId, authorId) {
  if (areConnected(db, viewerId, authorId)) return true;
  const viewer = db.users.find((u) => u.id === viewerId);
  const author = db.users.find((u) => u.id === authorId);
  return !!(viewer && author && !author.isPrivate && !viewer.isPrivate);
}

app.post('/api/posts/:id/like', (req, res) => {
  const { userId } = req.body;
  if (!userId) return res.status(400).json({ error: 'userId is required.' });
  const db = readDb();
  const post = db.posts.find((p) => p.id === req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found.' });
  if (!canViewPost(db, userId, post.authorId)) {
    return res.status(403).json({ error: 'You do not have permission to interact with this post.' });
  }
  if (!post.likes) post.likes = [];
  if (post.likes.includes(userId)) {
    post.likes = post.likes.filter((id) => id !== userId);
  } else {
    post.likes.push(userId);
  }
  writeDb(db);
  res.json({ likes: post.likes });
});

app.post('/api/posts/:id/comment', (req, res) => {
  const { authorId, text } = req.body;
  if (!authorId) return res.status(400).json({ error: 'authorId is required.' });
  if (!text || !text.trim()) return res.status(400).json({ error: 'Comment cannot be empty.' });
  const db = readDb();
  const post = db.posts.find((p) => p.id === req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found.' });
  if (!canViewPost(db, authorId, post.authorId)) {
    return res.status(403).json({ error: 'You do not have permission to comment on this post.' });
  }
  if (!post.comments) post.comments = [];
  const comment = {
    id: 'cm_' + crypto.randomUUID().slice(0, 8),
    authorId,
    text: text.trim(),
    createdAt: new Date().toISOString()
  };
  post.comments.push(comment);
  writeDb(db);
  res.status(201).json(comment);
});

// Direct Messages (Strictly between connected users!)
app.get('/api/messages', (req, res) => {
  const { userId, otherUserId } = req.query;
  if (!userId || !otherUserId) {
    return res.status(400).json({ error: 'userId and otherUserId are required.' });
  }
  const db = readDb();
  if (!areConnected(db, userId, otherUserId)) {
    return res.status(403).json({ error: 'Permission required: you can only message connected users.' });
  }
  const thread = db.messages
    .filter(
      (m) =>
        (m.fromId === userId && m.toId === otherUserId) ||
        (m.fromId === otherUserId && m.toId === userId)
    )
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  res.json(thread);
});

app.post('/api/messages', (req, res) => {
  const { fromId, toId, text } = req.body;
  if (!fromId || !toId || !text || !text.trim()) {
    return res.status(400).json({ error: 'fromId, toId, and text are required.' });
  }
  const db = readDb();
  if (!areConnected(db, fromId, toId)) {
    return res.status(403).json({ error: 'Permission required: you can only message connected users.' });
  }
  const msg = {
    id: 'm_' + crypto.randomUUID().slice(0, 8),
    fromId,
    toId,
    text: text.trim(),
    createdAt: new Date().toISOString()
  };
  db.messages.push(msg);
  writeDb(db);
  res.status(201).json(msg);
});

// Streak
app.get('/api/streak', (req, res) => {
  const { userId } = req.query;
  if (!userId) return res.status(400).json({ error: 'userId is required.' });
  const db = readDb();
  const conn = db.connections.find((c) => c.users.includes(userId));
  if (!conn) return res.json({ paired: false, count: 0 });

  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const s = (db.streaks && db.streaks[conn.id]) || { count: 0, lastDate: null, sharedToday: {} };
  const activeCount =
    s.lastDate === today || s.lastDate === yesterday ? s.count : 0;
  const partnerId = conn.users.find((id) => id !== userId);
  const sharedToday = s.lastSharedDay === today ? s.sharedToday : {};
  const now = Date.now();
  const snaps = (db.streakSnaps || [])
    .filter((sn) => sn.connectionId === conn.id && new Date(sn.expiresAt).getTime() > now)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((sn) => ({
      ...sn,
      author: sanitizeUser(db.users.find((u) => u.id === sn.authorId))
    }));

  res.json({
    paired: true,
    count: activeCount,
    todaySharedByMe: !!sharedToday[userId],
    todaySharedByPartner: !!sharedToday[partnerId],
    lastDate: s.lastDate,
    snaps
  });
});

app.post('/api/streak/snap', (req, res) => {
  const { authorId, mediaUrl, mediaType, caption = '' } = req.body;
  if (!authorId || !mediaUrl) {
    return res.status(400).json({ error: 'authorId and mediaUrl are required.' });
  }
  const db = readDb();
  const conn = db.connections.find((c) => c.users.includes(authorId));
  if (!conn) {
    return res.status(400).json({ error: 'You must be paired with a partner to send a Streak Snap.' });
  }
  if (!db.streakSnaps) db.streakSnaps = [];
  const now = Date.now();
  const snap = {
    id: 'sn_' + crypto.randomUUID().slice(0, 8),
    connectionId: conn.id,
    authorId,
    mediaUrl,
    mediaType: mediaType || 'image',
    caption: caption.trim(),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 24 * 60 * 60 * 1000).toISOString()
  };
  db.streakSnaps.push(snap);
  updateStreak(db, authorId);
  writeDb(db);
  res.status(201).json(snap);
});

// Timeline, Gratitude & Journey
app.get('/api/extras', (req, res) => {
  const { userId } = req.query;
  if (!userId) return res.status(400).json({ error: 'userId is required.' });
  const db = readDb();

  const milestones = (db.milestones || [])
    .filter((m) => areConnected(db, userId, m.userId))
    .sort((a, b) => new Date(b.date || b.createdAt) - new Date(a.date || a.createdAt))
    .map((m) => ({ ...m, author: sanitizeUser(db.users.find((u) => u.id === m.userId)) }));

  const gratitudes = (db.gratitudes || [])
    .filter((g) => areConnected(db, userId, g.userId))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((g) => ({ ...g, author: sanitizeUser(db.users.find((u) => u.id === g.userId)) }));

  const conn = db.connections.find((c) => c.users.includes(userId));
  const daysConnected = conn
    ? Math.max(1, Math.ceil((Date.now() - new Date(conn.createdAt).getTime()) / 86400000))
    : 0;
  const myPostsCount = db.posts.filter((p) => p.authorId === userId).length;
  const mySpotsCount = (db.spots || []).filter((s) => s.authorId === userId).length;

  res.json({
    milestones,
    gratitudes,
    journey: {
      daysConnected,
      postsCount: myPostsCount,
      spotsCount: mySpotsCount,
      milestonesCount: milestones.length,
      gratitudesCount: gratitudes.length
    }
  });
});

app.post('/api/milestones', (req, res) => {
  const { userId, title, date, note = '' } = req.body;
  if (!userId || !title || !title.trim()) {
    return res.status(400).json({ error: 'userId and title are required.' });
  }
  const db = readDb();
  if (!db.milestones) db.milestones = [];
  const item = {
    id: 'ms_' + crypto.randomUUID().slice(0, 8),
    userId,
    title: title.trim(),
    date: date || new Date().toISOString().slice(0, 10),
    note: note.trim(),
    createdAt: new Date().toISOString()
  };
  db.milestones.push(item);
  writeDb(db);
  res.status(201).json(item);
});

app.post('/api/gratitude', (req, res) => {
  const { userId, text } = req.body;
  if (!userId || !text || !text.trim()) {
    return res.status(400).json({ error: 'userId and text are required.' });
  }
  const db = readDb();
  if (!db.gratitudes) db.gratitudes = [];
  const item = {
    id: 'gr_' + crypto.randomUUID().slice(0, 8),
    userId,
    text: text.trim(),
    createdAt: new Date().toISOString()
  };
  db.gratitudes.push(item);
  writeDb(db);
  res.status(201).json(item);
});

// Global error handler (returns JSON instead of HTML error pages)
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'File too large. Maximum allowed size is 15 MB.' });
    }
    return res.status(400).json({ error: err.message });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }
  console.error('Server error:', err);
  res.status(500).json({ error: 'Internal server error.' });
});

initDb()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Knot server running at http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to initialize database:', err);
    process.exit(1);
  });
