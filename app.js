const express = require('express');

const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_PASS
  }
});

async function sendResendEmail({ from, to, subject, html, idempotencyKey }) {
  const headers = {
    Authorization: 'Bearer ' + process.env.RESEND_API_KEY,
    'Content-Type': 'application/json'
  };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers,
      body: JSON.stringify({ from, to: [to], subject, html }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      console.error('Resend rejected the email. HTTP status:', response.status);
      return;
    }
    const { id } = await response.json();
    if (id) console.log('Resend accepted email:', id);
    else console.error('Resend returned no email ID.');
    return id;
  } catch (err) {
    console.error('Resend email failed:', err.name);
  }
}

async function sendNotification(subject, html) {
  const { RESEND_API_KEY, NOTIFICATION_FROM, NOTIFICATION_TO, GMAIL_USER } = process.env;
  if (RESEND_API_KEY) {
    if (!NOTIFICATION_FROM || !NOTIFICATION_TO) {
      console.warn('Email notification skipped: NOTIFICATION_FROM or NOTIFICATION_TO is missing.');
      return;
    }
    return sendResendEmail({ from: NOTIFICATION_FROM, to: NOTIFICATION_TO, subject, html });
  }
  if (!GMAIL_USER) {
    console.warn('Email notification skipped: no email provider configured.');
    return;
  }
  try {
    await transporter.sendMail({
      from: '"Snap & Snacks" <' + process.env.GMAIL_USER + '>',
      to: process.env.GMAIL_USER,
      subject,
      html
    });
    console.log('📧 Notification sent!');
  } catch (err) {
    console.error('📧 Email error:', err.message);
  }
}

const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many login attempts. Please try again after 15 minutes.'
});

const commentLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  message: 'Too many comments. Please wait a minute.'
});

const contactLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: 'Too many messages. Please try again later.'
});

const newsletterLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: 'Too many newsletter requests. Please try again later.'
});


const session = require('express-session');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const twoFactor = require('./admin-two-factor');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const os = require('os');
let sharp;
try { sharp = require('sharp'); } catch (e) { sharp = null; }

const cloudinary = require('cloudinary').v2;
const cloudinaryCredentials = {
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME?.trim(),
  api_key: process.env.CLOUDINARY_API_KEY?.trim(),
  api_secret: process.env.CLOUDINARY_API_SECRET?.trim()
};
const USE_CLOUDINARY = Boolean(process.env.CLOUDINARY_URL || Object.values(cloudinaryCredentials).some(Boolean));
if (USE_CLOUDINARY && !process.env.CLOUDINARY_URL) {
  cloudinary.config(cloudinaryCredentials);
}

const isProduction = process.env.NODE_ENV === 'production';
const siteOrigin = new URL(process.env.SITE_URL || 'https://snapandsnacks.com').origin;
const galleryWidths = [320, 640, 960];
const storyWidths = [320, 640, 960, 1440, 1920];
const imageFilename = /^[^./\\:\x00][^/\\:\x00]*\.(?:jpe?g|png|gif|webp)$/i;
const storyCoverSizes = '(max-width: 640px) calc(100vw - 2rem), (max-width: 1252px) calc(100vw - 3.5rem), 1196px';
const articleImageSizes = '(max-width: 640px) calc(100vw - 2rem), (max-width: 744px) calc(100vw - 3.5rem), (max-width: 1119px) 688px, (max-width: 1252px) calc(100vw - 23.25rem), 880px';
const topics = [
  { slug: 'travel', name: 'Travel', description: 'Places, journeys, and stories from the road.', cover: '/gallery-uploads/lumbini.jpg' },
  { slug: 'food', name: 'Food', description: 'Memorable meals, street food, and places to eat.', cover: '/uploads/dhal-bhat.jpg' },
  { slug: 'lifestyle', name: 'Lifestyle', description: 'Everyday discoveries and life between trips.', cover: '/gallery-uploads/back.jpg' }
];
const places = [
  { slug: 'sailung', name: 'Sailung', region: 'Dolakha', names: /\b(?:sailung|shailung)\b/i, description: 'Hilltop walks and mountain views.' },
  { slug: 'pokhara', name: 'Pokhara', region: 'Kaski', names: /\bpokhara\b/i, description: 'Lakeside walks and views of the mountains.' },
  { slug: 'boudha', name: 'Boudha', region: 'Kathmandu', names: /\b(?:bouddha|boudha|boudhanath|baudhanath)\b/i, description: 'Streets and stories around the stupa.' },
  { slug: 'bethanchowk', name: 'Bethanchowk', region: 'Kavrepalanchok', names: /\b(?:bethanchowk|bethanchwok)\b/i, description: 'Village life and a quieter route into the hills.' }
];

const trekkingRoutes = [
  {
    name: 'Panch Pokhari',
    region: 'Sindhupalchok',
    slug: 'panch-pokhari-trek-from-kathmandu-my-three-day-trip-to-the-five-lakes-1798625142750',
    description: 'A rough motorbike ride to Deurali, a night by the fire in Chokkar Danda, and a viewpoint overlooking all five lakes.',
    details: [['Trip from Kathmandu', '3 days'], ['Walk started at', 'Deurali']]
  },
  {
    name: 'Pikey Peak',
    region: 'Lower Solukhumbu',
    slug: 'pikey-peak-from-kathmandu-my-three-day-motorbike-and-trekking-trip-1798628459703',
    description: 'Ride to Jhapre, walk to base camp, and see the Himalayan skyline from the summit after an overnight snowfall.',
    details: [['Trip from Kathmandu', '3 days'], ['Walk started at', 'Jhapre'], ['What we spent', 'About NPR 12,000 for two']]
  }
];
const trekkingStorySlugs = trekkingRoutes.map(route => route.slug);

function matchesPlace(post, place) {
  return [post.title, ...(post.tags || [])].some(value => place.names.test(value || ''));
}
const newsletterRecord = { name: 'newsletter', message: 'Newsletter subscriber' };
const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET is not set; sessions will be invalidated when the server restarts.');
}

// ─── Detect environment ───────────────────────────────────────────
const USE_MONGO = !!process.env.MONGODB_URI;
let Post, Gallery, Message, Admin, mongoose;

if (USE_MONGO) {
  mongoose = require('mongoose');
  const PostSchema = new mongoose.Schema({
    id: Number, title: String, content: String,
    category: String, tags: [String], image: String,
    date: String, slug: String, status: String,
    pinned: Boolean, views: Number, comments: Array,
    metaTitle: String, metaDescription: String, editedAt: Number, scheduledAt: Number
  });

  PostSchema.index({ status: 1, scheduledAt: 1 });

  const GallerySchema = new mongoose.Schema({
    id: Number, src: String, caption: String, date: String,
    altText: String, displayOrder: Number, featured: Boolean
  });
  const MessageSchema = new mongoose.Schema({
    id: Number, name: String, email: String,
    message: String, date: String, read: Boolean
  });
  const AdminSchema = new mongoose.Schema({
    username: String, password: String,
    mfa: { type: new mongoose.Schema({ secret: String, lastStep: Number, recovery: [String] }, { _id: false }), default: undefined }
  });

  Post    = mongoose.model('Post',    PostSchema);
  Gallery = mongoose.model('Gallery', GallerySchema);
  Message = mongoose.model('Message', MessageSchema);
  Admin   = mongoose.model('Admin',   AdminSchema);
}

// ─── JSON Database (local fallback) ───────────────────────────────
const DB_FILE = path.join(__dirname, 'blog.json');

function initialAdmin() {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD;
  if (!password && isProduction) {
    throw new Error('ADMIN_PASSWORD must be set before starting in production.');
  }
  if (!password) console.warn('Using the development-only default admin password. Change it before deployment.');
  return { username, password: bcrypt.hashSync(password || 'admin123', 12) };
}

function readDB() {
  if (!fs.existsSync(DB_FILE)) {
    const initial = {
      posts: [], gallery: [],
      admin: initialAdmin()
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  if (!data.posts)   data.posts   = [];
  if (!data.gallery) data.gallery = [];
  if (!data.admin)   data.admin   = initialAdmin();
  return data;
}
function writeDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

// ─── Image conversion ─────────────────────────────────────────────
async function removeUploadFile(filePath) {
  try {
    await fs.promises.rm(filePath, { force: true });
  } catch (err) {
    console.error('Image file cleanup failed:', err.code);
  }
}

async function uploadImages(files, folder, localDirectory) {
  if (!files.length) return;
  try {
    if (USE_CLOUDINARY) {
      const { cloud_name, api_key, api_secret } = cloudinary.config();
      if (!cloud_name || !api_key || !api_secret) {
        throw new Error('Cloudinary credentials are incomplete.');
      }
    }
    for (const file of files) {
      await convertToJpg(file);
      if (USE_CLOUDINARY) {
        const result = await cloudinary.uploader.upload(file.path, { folder, resource_type: 'image' });
        if (!result.secure_url) throw new Error('Cloudinary did not return an image URL.');
        file.uploadedSrc = result.secure_url;
      } else {
        file.uploadedSrc = '/' + localDirectory + '/' + file.filename;
      }
    }
  } catch (err) {
    console.error('Image upload failed:', err.http_code || err.code || err.message);
    const uploadError = new Error('Image upload failed. Check the image and upload configuration, then try again.', { cause: err });
    uploadError.code = 'IMAGE_UPLOAD_FAILED';
    throw uploadError;
  } finally {
    if (USE_CLOUDINARY) await Promise.all(files.map(file => removeUploadFile(file.path)));
  }
}

async function convertToJpg(file) {
  if (!sharp) return; // skip if sharp not available
  const originalPath = file.path;
  const finalPath = path.join(path.dirname(originalPath), path.parse(file.filename).name + '.jpg');
  const tmpPath = finalPath + '.tmp.jpg';
  try {
    await sharp(originalPath)
      .rotate()
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toFile(tmpPath);
    await fs.promises.rename(tmpPath, finalPath);
    file.path = finalPath;
    file.filename = path.basename(finalPath);
    if (originalPath !== finalPath) await removeUploadFile(originalPath);
  } catch (err) {
    console.error('Image conversion error:', err.message);
    await removeUploadFile(tmpPath);
  }
}

// ─── App ──────────────────────────────────────────────────────────
const app = express();
app.locals.siteUrl = pathname => siteOrigin + pathname;
app.locals.topics = topics;
function imageSrcset(src, widths) {
  if (typeof src !== 'string') return null;
  let thumbnail;
  const local = /^\/(uploads|gallery-uploads)\/([^?#]+)$/.exec(src);
  if (sharp && local) {
    let filename;
    try { filename = decodeURIComponent(local[2]); } catch {}
    if (filename && imageFilename.test(filename)) {
      const encodedName = encodeURIComponent(filename);
      const endpoint = local[1] === 'uploads' ? '/post-thumbnails/' : '/gallery-thumbnails/';
      thumbnail = width => endpoint + width + '/' + encodedName;
    }
  }
  if (/^https:\/\/res\.cloudinary\.com\/[\w-]+\/image\/upload\/v\d+\/[^?#,\s]+$/.test(src)) {
    thumbnail = width => src.replace('/image/upload/', '/image/upload/c_limit,w_' + width + '/q_auto/f_auto/');
  }
  return thumbnail ? widths.map(width => thumbnail(width) + ' ' + width + 'w').join(', ') : null;
}
app.locals.gallerySrcset = src => imageSrcset(src, galleryWidths);

function responsiveImageAttributes(src, sizes, large = false) {
  const srcset = imageSrcset(src, large ? storyWidths : galleryWidths);
  if (!srcset) return '';
  return 'srcset="' + escapeHtml(srcset) + '" sizes="' + escapeHtml(sizes) +
    '" onerror="this.onerror = null; this.removeAttribute(\'srcset\')"';
}
app.locals.responsiveImageAttributes = responsiveImageAttributes;
app.locals.articleImageSizes = articleImageSizes;
app.locals.storyCoverSizes = storyCoverSizes;
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://www.googletagmanager.com"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'", "https://www.google-analytics.com"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'self'"],
      formAction: ["'self'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(express.urlencoded({ extended: false, limit: '100kb', parameterLimit: 100 }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '7d', etag: true }));
app.use(session({
  name: 'snapandsnack.sid', secret: sessionSecret, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: isProduction, maxAge: 1000 * 60 * 60 * 8 }
}));

function csrfToken(req) {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  return req.session.csrfToken;
}
function csrfProtection(req, res, next) {
  res.locals.csrfToken = csrfToken(req);
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return next();
  }
  const supplied = (req.body && req.body._csrf) || req.query._csrf;
  const expected = req.session.csrfToken;
  if (typeof supplied === 'string' && typeof expected === 'string' &&
      /^[0-9a-f]{64}$/.test(supplied) && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
    return next();
  }
  return res.status(403).send('Invalid or missing form token. Please refresh the page and try again.');
}
app.use('/admin', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, csrfProtection);
app.use((req, res, next) => {
  if (!res.locals.csrfToken) res.locals.csrfToken = csrfToken(req);
  next();
});

// ─── Uploads ──────────────────────────────────────────────────────
function imageStorage(localDirectory) {
  return multer.diskStorage({
    destination: USE_CLOUDINARY ? os.tmpdir() : path.join(__dirname, 'public', localDirectory),
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname).toLowerCase())
  });
}
const imageFilter = (req, file, cb) => {
  const allowedExtensions = new Set(['.jpeg', '.jpg', '.png', '.gif', '.webp']);
  const allowedMimes = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
  const ext = allowedExtensions.has(path.extname(file.originalname).toLowerCase());
  const mime = allowedMimes.has(file.mimetype);
  if (ext && mime) {
    cb(null, true);
  } else {
    cb(Object.assign(new Error('Only image files are allowed.'), { status: 400 }), false);
  }
};

const uploadPost    = multer({ storage: imageStorage('uploads'), limits: { fileSize: 10 * 1024 * 1024 }, fileFilter: imageFilter });
const uploadGallery = multer({ storage: imageStorage('gallery-uploads'), limits: { fileSize: 10 * 1024 * 1024 }, fileFilter: imageFilter });

// ─── Helpers ──────────────────────────────────────────────────────
function adminAccount(username) {
  if (USE_MONGO) return Admin.findOne(username ? { username } : {}).lean();
  const admin = readDB().admin;
  return !username || username === admin.username ? admin : null;
}

async function hasAdminSession(req) {
  if (!req.session.loggedIn) return false;
  const admin = await adminAccount(req.session.adminUsername);
  return !!admin && (!admin.mfa?.secret || req.session.mfaVerified === true);
}

async function requireLogin(req, res, next) {
  if (await hasAdminSession(req)) return next();
  res.redirect('/admin/login');
}

function startAdminSession(req, res, next, admin, state) {
  req.session.regenerate(error => {
    if (error) return next(error);
    req.session.adminUsername = admin.username;
    if (state === 'pending') {
      req.session.mfaExpires = Date.now() + 5 * 60 * 1000;
      req.session.mfaPasswordVersion = crypto.createHash('sha256').update(admin.password).digest('hex');
    } else {
      req.session.loggedIn = true;
      req.session.mfaVerified = state === 'verified';
    }
    req.session.save(error => error ? next(error) : res.redirect(state === 'pending' ? '/admin/verify' : '/admin'));
  });
}
function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.replace(/\0/g, '').trim().slice(0, maxLength) : '';
}
function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;
}
function isImageFile(filePath) {
  const bytes = fs.readFileSync(filePath).subarray(0, 12);
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const gif = bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a';
  const webp = bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  return jpeg || png || gif || webp;
}
function verifyImageUploads(req, res, next) {
  const files = req.files || [];
  if (files.every(file => isImageFile(file.path))) return next();
  files.forEach(file => { if (fs.existsSync(file.path)) fs.unlinkSync(file.path); });
  return res.status(400).send('Only valid image files are allowed.');
}
function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
}
function socialImageUrl(image) {
  if (image) {
    try {
      const url = new URL(image, siteOrigin);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
    } catch {
      // Use the site image if an older post has an invalid image URL.
    }
  }
  return new URL('/logo.png', siteOrigin).href;
}
function safeUrl(value) {
  const url = String(value).trim();
  if (url.startsWith('/uploads/') || url.startsWith('/gallery-uploads/')) return url;
  if (url.startsWith('/') && !url.startsWith('//')) return url; // internal links like /post/slug, /blog, /tags/xyz
  try {
    const parsed = new URL(url);
    return ['http:', 'https:', 'mailto:'].includes(parsed.protocol) ? url : '#';
  } catch { return '#'; }
}
function slugify(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Date.now();
}
function formatDate(d) {
  return new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}
const unpublishedStatuses = ['draft', 'scheduled'];
const isPublicPost = post => !unpublishedStatuses.includes(post.status);
const nepalOffset = 345 * 60 * 1000;
app.locals.nepalDateTimeInput = timestamp => new Date(timestamp + nepalOffset).toISOString().slice(0, 16);
app.locals.nepalDateTime = timestamp => new Date(timestamp).toLocaleString('en-NP', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kathmandu'
}) + ' NPT';

function publicationSettings(body) {
  if (body.action !== 'schedule') {
    return { status: body.action === 'draft' ? 'draft' : 'published', scheduledAt: null };
  }
  const value = body.scheduledAt;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const time = Date.parse(value + '+05:45');
  if (!Number.isFinite(time) || time <= Date.now() || app.locals.nepalDateTimeInput(time) !== value) return null;
  return { status: 'scheduled', scheduledAt: time };
}

const publishedSchedule = scheduledAt => ({
  status: 'published',
  scheduledAt: null,
  date: new Date(scheduledAt).toLocaleDateString('en-US', {
    year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Kathmandu'
  })
});

async function publishDuePosts(now) {
  if (USE_MONGO) {
    const due = await Post.find({ status: 'scheduled', scheduledAt: { $lte: now } }).select('_id scheduledAt').lean();
    await Promise.all(due.map(({ _id, scheduledAt }) => Post.updateOne(
      { _id, status: 'scheduled', scheduledAt }, { $set: publishedSchedule(scheduledAt) }
    )));
    return;
  }
  const db = readDB();
  const due = db.posts.filter(post => post.status === 'scheduled' && Number.isFinite(post.scheduledAt) && post.scheduledAt <= now);
  for (const post of due) Object.assign(post, publishedSchedule(post.scheduledAt));
  if (due.length) writeDB(db);
}

let scheduleCheck;
let nextScheduleCheck = 0;
function checkPublicationSchedule() {
  if (scheduleCheck) return scheduleCheck;
  const now = Date.now();
  if (now < nextScheduleCheck) return;
  nextScheduleCheck = now + 15000;
  scheduleCheck = publishDuePosts(now).finally(() => { scheduleCheck = null; });
  return scheduleCheck;
}

// Catch up before serving dynamic pages, including when the host wakes from idle.
app.use(async (req, res, next) => {
  try { await checkPublicationSchedule(); }
  catch (err) { console.error('Scheduled publication check failed:', err.name); }
  next();
});

function processInlineImages(content, files) {
  if (!files || files.length === 0) return content;
  let result = content;
  files.forEach(file => {
    const tag1 = '[image:' + file.fieldname + ']';
    const tag2 = '[image: ' + file.fieldname + ']';
    const imgPath = file.uploadedSrc;
    result = result.split(tag1).join('[image:' + imgPath + ']');
    result = result.split(tag2).join('[image:' + imgPath + ']');
  });
  return result;
}
function renderContent(text) {
  if (!text) return '';
  const images = [];
  const content = text.replace(/\[image:([^\]\r\n]+)\]/g, (_, src) => {
    images.push(src.trim());
    return '\0image' + (images.length - 1) + '\0';
  });
  return escapeHtml(content)
    .replace(/^#### (.+)$/gm, '<h4 class="post-h4">$1</h4>')
    .replace(/^### (.+)$/gm, '<h3 class="post-h3">$1</h3>')
    .replace(/^## (.+)$/gm, '<h2 class="post-h2">$1</h2>')
    .replace(/^---$/gm, '<hr class="post-hr">')
    .replace(/^> (.+)$/gm, '<blockquote class="post-quote">$1</blockquote>')
    .replace(/^• (.+)$/gm, '<li class="post-li">$1</li>')
    .replace(/^[0-9]+\. (.+)$/gm, '<li class="post-li post-li-num">$1</li>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/~~(.+?)~~/g, '<del>$1</del>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, label, url) =>
      url.includes('\0') ? match : '<a href="' + safeUrl(url) + '" target="_blank" rel="noopener noreferrer" class="post-link-inline">' + label + '</a>')
    .replace(/\n/g, '<br>')
    .replace(/\0image(\d+)\0/g, (_, index) => {
      const src = images[index];
      if (!src) return '';
      const attributes = responsiveImageAttributes(src, articleImageSizes, true);
      return '</p><img src="' + escapeHtml(src) + '" alt="Photo from Snap &amp; Snacks" class="inline-post-img" loading="lazy" decoding="async" ' + attributes + '><p>';
    });
}


// ═══════════════════════════════════════════════════════════════════
// PUBLIC ROUTES
// ═══════════════════════════════════════════════════════════════════

function orderGallery(photos) {
  const position = photo => Number.isInteger(photo.displayOrder) ? photo.displayOrder : Number.MAX_SAFE_INTEGER;
  return [...photos].sort((a, b) => position(a) - position(b) || b.id - a.id);
}

function selectHomepagePhotos(featured, newest) {
  const picked = orderGallery(featured).slice(0, 4);
  const ids = new Set(picked.map(photo => photo.id));
  return picked.concat(newest.filter(photo => !ids.has(photo.id))).slice(0, 4);
}

app.get('/', async (req, res, next) => {
  try {
    let posts, foodStories, newestTravel, trekStory, latestPhotos, storyCount, photoCount;
    if (USE_MONGO) {
      const visible = { status: { $nin: unpublishedStatuses } };
      const fields = 'slug title category date image content';
      const [recentPosts, food, travel, trek, featured, newest, publishedCount, galleryCount] = await Promise.all([
        Post.find(visible).sort({ id: -1 }).limit(3).select(fields).lean(),
        Post.find({ ...visible, category: 'Food' }).sort({ id: -1 }).limit(2).select(fields).lean(),
        Post.findOne({ ...visible, category: 'Travel' }).sort({ id: -1 }).select('image').lean(),
        Post.findOne({ ...visible, slug: trekkingStorySlugs[1] }).select('image content').lean(),
        Gallery.find({ featured: true }).lean(),
        Gallery.find().sort({ id: -1 }).limit(4).lean(),
        Post.countDocuments(visible), Gallery.countDocuments()
      ]);
      posts = recentPosts;
      foodStories = food;
      newestTravel = travel;
      storyCount = publishedCount;
      photoCount = galleryCount;
      trekStory = trek;
      latestPhotos = selectHomepagePhotos(featured, newest);
    } else {
      const db = readDB();
      const published = db.posts.filter(isPublicPost).sort((a, b) => b.id - a.id);
      posts = published.slice(0, 3);
      newestTravel = published.find(post => post.category === 'Travel');
      storyCount = published.length;
      photoCount = db.gallery.length;
      foodStories = published.filter(post => post.category === 'Food').slice(0, 2);
      trekStory = published.find(post => post.slug === trekkingStorySlugs[1]);
      const newest = [...db.gallery].sort((a, b) => b.id - a.id);
      latestPhotos = selectHomepagePhotos(newest.filter(photo => photo.featured === true), newest);
    }
    const trekPhoto = trekStory?.content?.match(/\[image:\s*(https:\/\/res\.cloudinary\.com\/[^\]\s]+)\]/g)?.at(-1)
      ?.replace(/^\[image:\s*|\]$/g, '') || trekStory?.image;
    res.render('home', { posts, foodStories, trekPhoto, newestTravel, latestPhotos,
      stats: { stories: storyCount, photos: photoCount, places: places.length, treks: trekkingRoutes.length } });
  } catch (err) { next(err); }
});

async function renderBlog(req, res, next, topic = null) {
  try {
    const category = topic?.name || cleanText(req.query.category, 50);
    const search = cleanText(req.query.search, 200);
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
    const published = USE_MONGO
      ? await Post.find(category ? { status: { $nin: unpublishedStatuses }, category } : { status: { $nin: unpublishedStatuses } }).sort({ id: -1 })
      : readDB().posts.filter(post => isPublicPost(post)).reverse();
    const categories = category && USE_MONGO
      ? await Post.distinct('category', { status: { $nin: unpublishedStatuses } })
      : [...new Set(published.map(post => post.category))];
    const posts = published.filter(post => {
      if (category && post.category !== category) return false;
      if (!terms.length) return true;
      const searchable = [post.title, post.content, ...(post.tags || [])].join(' ').toLowerCase();
      return terms.every(term => searchable.includes(term));
    });
    const blogFilterUrl = selected => {
      const params = new URLSearchParams();
      if (selected) params.set('category', selected);
      if (search) params.set('search', search);
      return params.size ? '/blog?' + params : '/blog';
    };
    let featuredPost = null;
    let popularTags = [];
    if (topic && !search) {
      featuredPost = posts.find(post => post.pinned) || posts[0] || null;
      const counts = new Map();
      for (const post of posts) {
        const tags = new Map((post.tags || []).filter(tag => typeof tag === 'string' && tag.trim())
          .map(tag => [tag.trim().toLowerCase(), tag.trim()]));
        for (const [key, label] of tags) {
          const entry = counts.get(key);
          if (entry) entry.count++;
          else counts.set(key, { label, count: 1 });
        }
      }
      popularTags = [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, 8);
    }
    res.render('blog', {
      posts, categories, activeCategory: category, search, blogFilterUrl, topic, featuredPost, popularTags
    });
  } catch (err) { next(err); }
}

app.get('/blog', (req, res, next) => renderBlog(req, res, next));
app.get(['/places', '/places/:slug'], async (req, res, next) => {
  const place = places.find(destination => destination.slug === req.params.slug);
  if (req.params.slug && !place) return next();
  const posts = USE_MONGO
    ? await Post.find({ status: { $nin: unpublishedStatuses } }).select('id title slug category tags image date').sort({ id: -1 }).lean()
    : readDB().posts.filter(post => isPublicPost(post)).sort((a, b) => b.id - a.id);
  const search = place ? '' : cleanText(req.query.search, 100);
  const query = search.toLowerCase();
  const destinations = (place ? [place] : places).map(destination => {
    const stories = posts.filter(post => matchesPlace(post, destination));
    return { ...destination, stories, image: stories.find(post => post.image)?.image };
  }).filter(destination => destination.stories.length &&
    (!query || [destination.name, destination.region, 'Nepal'].some(value => value.toLowerCase().includes(query)) ||
      destination.names.test(query)));
  if (place && !destinations.length) return next();
  res.render('places', { destinations, place, search });
});
app.get('/nepal-trekking', async (req, res) => {
  const stories = USE_MONGO
    ? await Post.find({ slug: { $in: trekkingStorySlugs }, status: { $nin: unpublishedStatuses } }).select('slug image').lean()
    : readDB().posts.filter(post => isPublicPost(post) && trekkingStorySlugs.includes(post.slug));
  const bySlug = new Map(stories.map(post => [post.slug, post]));
  res.render('nepal-trekking', {
    treks: trekkingRoutes.map(route => ({ ...route, story: bySlug.get(route.slug) }))
  });
});

app.get('/topics/:slug', (req, res, next) => {
  const topic = topics.find(item => item.slug === req.params.slug);
  if (!topic) return next();
  return renderBlog(req, res, next, topic);
});

function postPath(slug) {
  return '/post/' + encodeURIComponent(slug);
}

function renderPost(res, post, options) {
  const postUrl = siteOrigin + postPath(post.slug);
  const readTime = Math.max(1, Math.round(post.content.split(/\s+/).length / 200));
  res.render('post', {
    post, postUrl, readTime, renderContent, shareImageUrl: socialImageUrl(post.image),
    related: [], generalRelated: [], cuisineFollowup: null, trekkingFollowup: null, isTrekkingStory: false, categoryCounts: null, pending: false, commentError: null,
    isPreview: false, ...options
  });
}

function relatedPosts(post, candidates) {
  const normalizeTags = tags => new Set((tags || []).map(tag => tag.trim().toLowerCase()).filter(Boolean));
  const tags = normalizeTags(post.tags);
  return candidates
    .filter(candidate => candidate.slug !== post.slug)
    .map(candidate => ({
      post: candidate,
      shared: [...normalizeTags(candidate.tags)].filter(tag => tags.has(tag)).length,
      sameCategory: candidate.category === post.category
    }))
    .sort((a, b) => b.shared - a.shared || Number(b.sameCategory) - Number(a.sameCategory) || b.post.id - a.post.id)
    .map(candidate => candidate.post);
}

app.get('/post/:slug', async (req, res, next) => {
  try {
    let post, candidates, categoryCounts;
    if (USE_MONGO) {
      post = await Post.findOne({ slug: req.params.slug, status: { $nin: unpublishedStatuses } });
      if (!post) return res.status(404).render('404');
      post.views = (post.views || 0) + 1;
      await post.save();
      candidates = await Post.find({ slug: { $ne: post.slug }, status: { $nin: unpublishedStatuses } })
        .select('id slug title category tags image date').lean();
      categoryCounts = {
        Travel: await Post.countDocuments({ category: 'Travel', status: { $nin: unpublishedStatuses } }),
        Food: await Post.countDocuments({ category: 'Food', status: { $nin: unpublishedStatuses } }),
        Lifestyle: await Post.countDocuments({ category: 'Lifestyle', status: { $nin: unpublishedStatuses } })
      };
    } else {
      const db = readDB();
      post = db.posts.find(p => p.slug === req.params.slug && isPublicPost(p));
      if (!post) return res.status(404).render('404');
      if (!post.comments) post.comments = [];
      post.views = (post.views || 0) + 1;
      writeDB(db);
      candidates = db.posts.filter(p => isPublicPost(p));
      categoryCounts = {
        Travel: db.posts.filter(p => p.category === 'Travel' && isPublicPost(p)).length,
        Food: db.posts.filter(p => p.category === 'Food' && isPublicPost(p)).length,
        Lifestyle: db.posts.filter(p => p.category === 'Lifestyle' && isPublicPost(p)).length
      };
    }
    const recommendations = relatedPosts(post, candidates);
    const cuisineFollowup = post.slug === 'nepali-famous-dish-around-the-world-1779437826211'
      ? recommendations.find(candidate => candidate.slug === 'momo-nepal-s-most-loved-street-food-1779714219921')
      : null;
    const isTrekkingStory = trekkingStorySlugs.includes(post.slug);
    const trekkingFollowup = isTrekkingStory
      ? recommendations.find(candidate => trekkingStorySlugs.includes(candidate.slug))
      : null;
    const followup = cuisineFollowup || trekkingFollowup;
    const readNext = followup
      ? [followup, ...recommendations.filter(candidate => candidate.slug !== followup.slug)]
      : recommendations;
    renderPost(res, post, {
      related: recommendations.filter(candidate => candidate.category === post.category).slice(0, 2),
      generalRelated: readNext.slice(0, 3), cuisineFollowup, trekkingFollowup, isTrekkingStory, categoryCounts, pending: req.query.pending === '1',
      commentError: req.query.commentError === 'invalid'
        ? 'Enter a name and comment within the length limits, and use a valid email address if you provide one.'
        : req.query.commentError === 'unavailable' ? 'Your comment could not be saved. Please try again.' : null
    });
  } catch (err) { next(err); }
});

app.post('/post/:slug/comment', commentLimiter, csrfProtection, async (req, res) => {
  const name = cleanText(req.body?.name, 101);
  const email = cleanText(req.body?.email, 255);
  const comment = cleanText(req.body?.comment, 2001);
  const pathToPost = postPath(req.params.slug);
  if (!name || name.length > 100 || !comment || comment.length > 2000 || (email && !isValidEmail(email))) {
    return res.redirect(303, pathToPost + '?commentError=invalid#comments');
  }
  try {
    if (USE_MONGO) {
      const post = await Post.findOne({ slug: req.params.slug, status: { $nin: unpublishedStatuses } });
      if (!post) return res.redirect('/');
      if (!post.comments) post.comments = [];
      post.comments.push({ id: Date.now(), name: name.trim(), email: email ? email.trim() : '', comment: comment.trim(), date: formatDate(new Date()), approved: false });
      await post.save();
      sendNotification(
        `💬 New comment on "${post.title}"`,
        `<h2>New comment!</h2>
        <p><strong>Post:</strong> ${escapeHtml(post.title)}</p>
        <p><strong>Name:</strong> ${escapeHtml(name)}</p>
        <p><strong>Email:</strong> ${escapeHtml(email || 'Not provided')}</p>
        <p><strong>Comment:</strong> ${escapeHtml(comment)}</p>
        <p>⏳ Awaiting your approval.</p>
<a href="https://snapandsnacks.com/admin">Review in dashboard →</a>`
      );
    } else {
      const db = readDB();
      const post = db.posts.find(p => p.slug === req.params.slug && isPublicPost(p));
      if (!post) return res.redirect('/');
      if (!post.comments) post.comments = [];
      post.comments.push({ id: Date.now(), name: name.trim(), email: email ? email.trim() : '', comment: comment.trim(), date: formatDate(new Date()), approved: false });
      writeDB(db);

      sendNotification(
  `💬 New comment on "${post.title}"`,
  `<h2>New comment!</h2>
  <p><strong>Post:</strong> ${escapeHtml(post.title)}</p>
  <p><strong>Name:</strong> ${escapeHtml(name)}</p>
  <p><strong>Email:</strong> ${escapeHtml(email || 'Not provided')}</p>
  <p><strong>Comment:</strong> ${escapeHtml(comment)}</p>
  <p>⏳ Awaiting your approval.</p>
<a href="https://snapandsnacks.com/admin">Review in dashboard →</a>`
);
    }
    res.redirect(303, pathToPost + '?pending=1#comments');
  } catch (err) {
    res.redirect(303, pathToPost + '?commentError=unavailable#comments');
  }
});

async function serveThumbnail(req, res, next) {
  const { width, filename } = req.params;
  if (!storyWidths.some(size => String(size) === width) || !imageFilename.test(filename)) return next();
  const directory = req.route.path.startsWith('/post-thumbnails/') ? 'uploads' : 'gallery-uploads';
  const originalUrl = '/' + directory + '/' + encodeURIComponent(filename);
  if (!sharp) return res.redirect(originalUrl);
  const filePath = path.join(__dirname, 'public', directory, filename);
  try {
    await fs.promises.access(filePath, fs.constants.R_OK);
  } catch (err) {
    if (err.code === 'ENOENT') return next();
    throw err;
  }
  let image;
  try {
    const source = sharp(filePath);
    if ((await source.metadata()).pages > 1) return res.redirect(originalUrl);
    image = await source.rotate().resize({ width: Number(width), withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  } catch {
    return res.redirect(originalUrl);
  }
  res.set('Cache-Control', 'public, max-age=86400').type('webp').send(image);
}
app.get('/post-thumbnails/:width/:filename', serveThumbnail);
app.get('/gallery-thumbnails/:width/:filename', serveThumbnail);

app.get('/gallery', async (req, res, next) => {
  try {
    const photos = USE_MONGO
      ? await Gallery.find().sort({ id: -1 })
      : [...readDB().gallery].reverse();
    res.render('gallery', { photos: orderGallery(photos) });
  } catch (err) { next(err); }
});

app.get('/tags', async (req, res) => {
  const posts = USE_MONGO
    ? await Post.find({ status: { $nin: unpublishedStatuses } })
    : readDB().posts.filter(p => isPublicPost(p));
  const tagMap = Object.create(null);
  posts.forEach(post => {
    (post.tags || []).forEach(tag => {
      if (!tagMap[tag]) tagMap[tag] = [];
      tagMap[tag].push(post);
    });
  });
  res.render('tags', { tagMap });
});

app.get('/tags/:tag', async (req, res) => {
  const allPosts = USE_MONGO
    ? await Post.find({ status: { $nin: unpublishedStatuses } })
    : readDB().posts.filter(p => isPublicPost(p));
  const tag = req.params.tag;
  const posts = allPosts.filter(p => (p.tags || []).includes(tag));
  if (posts.length === 0) return res.status(404).render('404');
  res.render('tag-posts', { tag, posts });
});

app.get('/archive', async (req, res) => {
  const posts = USE_MONGO
    ? await Post.find({ status: { $nin: unpublishedStatuses } }).sort({ id: -1 })
    : readDB().posts.filter(p => isPublicPost(p)).reverse();
  const archive = {};
  posts.forEach(post => {
    const date = new Date(post.id);
    const key = date.toLocaleDateString('en-US', { year: 'numeric', month: 'long' });
    if (!archive[key]) archive[key] = [];
    archive[key].push(post);
  });
  res.render('archive', { archive });
});

const newsletterResend = require('./newsletter-resend');

function syncNewsletterInBackground() {
  newsletterResend.syncSubscribers(newsletterSubscribers).catch(error => {
    console.error('Newsletter segment sync failed:', error.message);
  });
}

function sendNewsletterWelcome(email) {
  const from = process.env.NEWSLETTER_WELCOME_FROM?.trim();
  if (!process.env.RESEND_API_KEY || !from || /@resend\.dev\b/i.test(from)) return;
  const key = crypto.createHash('sha256').update(email.toLowerCase()).digest('hex');
  return sendResendEmail({
    from, to: email, subject: 'Welcome to Snap & Snacks!',
    html: `<p>Hey, I’m Aswin. Thanks for joining Snap &amp; Snacks!</p>
      <p>I’ll share travel stories from Nepal, memorable meals, and photos from the road.</p>
      <p>Meanwhile, take a look at <a href="${escapeHtml(siteOrigin + '/blog')}">the latest stories</a>.</p>
      <p>See you on the road,<br>Aswin</p>`,
    idempotencyKey: 'newsletter-welcome/' + key
  });
}

app.post('/newsletter', newsletterLimiter, csrfProtection, async (req, res) => {
  const email = cleanText(req.body?.email, 255);
  const respond = (status, message) => res.status(status).type('text').send(message);
  if (!isValidEmail(email)) return respond(400, 'Enter a valid email address.');
  try {
    let subscribed = false;
    if (USE_MONGO) {
      const exists = await Message.findOne({ ...newsletterRecord, email });
      if (!exists) {
        await Message.create({
          id: Date.now(), ...newsletterRecord, email,
          date: formatDate(new Date()), read: false
        });
        subscribed = true;
        sendNotification(
          `📧 New newsletter subscriber!`,
          `<h2>New subscriber!</h2>
          <p><strong>Email:</strong> ${escapeHtml(email)}</p>
          <a href="https://snapandsnacks.com/admin/newsletter">View subscribers →</a>`
        );
      }
    } else {
      const db = readDB();
      if (!db.newsletter) db.newsletter = [];
      if (!db.newsletter.includes(email.trim())) {
        db.newsletter.push(email.trim());
        writeDB(db);
        subscribed = true;
      }
    }
    if (subscribed) {
      syncNewsletterInBackground();
      sendNewsletterWelcome(email);
    }
    return respond(200, 'Thanks! You’re on the newsletter list.');
  } catch (err) {
    return respond(503, 'Subscription is temporarily unavailable. Please try again.');
  }
});

async function newsletterSubscribers() {
  const emails = USE_MONGO
    ? await Message.distinct('email', newsletterRecord)
    : (readDB().newsletter || []);
  return [...new Set(emails.filter(email => typeof email === 'string' && email.trim()))].sort();
}

app.get('/admin/newsletter', requireLogin, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.render('admin/newsletter', { subscribers: await newsletterSubscribers(), removed: req.query.removed === '1' });
});

const activeNewsletterSends = new Set();

async function renderNewsletterDraft(req, res) {
  const id = Number(req.params.id);
  const post = USE_MONGO
    ? await Post.findOne({ id })
    : readDB().posts.find(candidate => candidate.id === id);
  if (!post?.slug || !isPublicPost(post)) return res.sendStatus(404);

  const subject = post.title;
  const opening = String(post.metaDescription || post.content || '')
    .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const sentences = new Intl.Segmenter('en', { granularity: 'sentence' }).segment(opening);
  let excerpt = '';
  for (const { segment } of sentences) {
    const sentence = segment.trim();
    const next = excerpt ? excerpt + ' ' + sentence : sentence;
    if (next.length > 220 || !/[.!?]["'”’)]*$/.test(sentence)) break;
    excerpt = next;
  }
  excerpt ||= 'Read the full story on Snap & Snacks.';
  const url = siteOrigin + postPath(post.slug);
  const html = '<h1>' + escapeHtml(subject) + '</h1><p>' + escapeHtml(excerpt) +
    '</p><p><a href="' + escapeHtml(url) + '">Read the story</a></p>';
  const from = process.env.NEWSLETTER_WELCOME_FROM?.trim();
  const to = process.env.NOTIFICATION_TO?.trim();
  const canSend = Boolean(from && to && process.env.RESEND_API_KEY && isValidEmail(to));
  const canSave = Boolean(from && newsletterResend.enabled);
  let draftUrl = '';
  let message = '';
  if (req.method === 'POST' && req.body.action === 'save-resend') {
    try {
      if (!canSave) throw new Error('Resend draft settings are missing');
      await newsletterResend.syncSubscribers(newsletterSubscribers);
      const draftId = await newsletterResend.saveDraft({ postId: id, from, subject, html });
      draftUrl = 'https://resend.com/broadcasts/' + encodeURIComponent(draftId) + '/editor';
    } catch (error) {
      console.error('Newsletter draft save failed:', error.message);
      res.status(502);
      message = 'Could not save the Resend draft. Check the configuration and try again.';
    }
  } else if (req.method === 'POST' && req.body.action === 'test') {
    const sent = canSend && await sendResendEmail({ from, to, subject: '[Test] ' + subject, html });
    if (sent) return res.redirect(303, req.path + '?test=accepted');
    res.status(502);
    message = canSend ? 'The test email could not be sent. Try again.' : 'Test email settings are missing.';
  }

  let segments = [];
  let recipientReview = null;
  let confirmation = '';
  let broadcastUrl = '';
  if (canSave) {
    try {
      const action = req.method === 'POST' && req.body.action;
      if (action === 'review-segment' || action === 'confirm-broadcast') {
        // A fresh read is required before both review and dispatch.
        await newsletterResend.syncSubscribers(newsletterSubscribers);
        recipientReview = await newsletterResend.reviewSegment(req.body.segmentId);
        if (!recipientReview) {
          res.status(400);
          message = 'Choose an available Resend segment.';
        } else {
          const digest = crypto.createHash('sha256').update(JSON.stringify([
            id, from, subject, html, recipientReview.segment.id, recipientReview.recipients
          ])).digest('hex');
          const previous = req.session.newsletterReview;
          if (action === 'confirm-broadcast' && previous && previous.token === req.body.confirmation &&
              previous.digest === digest && previous.expires > Date.now() && recipientReview.recipients.length) {
            const reference = previous.token;
            if (activeNewsletterSends.has(reference)) return res.status(409).send('This broadcast is already being submitted.');
            activeNewsletterSends.add(reference);
            delete req.session.newsletterReview;
            try {
              await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
              const broadcastId = await newsletterResend.sendReviewedBroadcast({
                review: recipientReview, from, subject, html, reference
              });
              if (broadcastId) {
                broadcastUrl = 'https://resend.com/broadcasts/' + encodeURIComponent(broadcastId);
                recipientReview = null;
              } else {
                res.status(409);
                message = 'The recipient list changed before submission. Review it again before sending.';
                recipientReview = null;
              }
            } finally {
              setTimeout(() => activeNewsletterSends.delete(reference), 10 * 60 * 1000).unref();
            }
          } else {
            if (action === 'confirm-broadcast') {
              res.status(409);
              message = 'The review expired or the content or recipients changed. Review the current list before confirming.';
            }
            if (recipientReview.recipients.length) {
              confirmation = crypto.randomBytes(16).toString('hex');
              req.session.newsletterReview = { token: confirmation, digest, expires: Date.now() + 10 * 60 * 1000 };
            }
          }
        }
      }
      if (!broadcastUrl) segments = await newsletterResend.listSendSegments();
    } catch (error) {
      console.error('Newsletter recipient workflow failed:', error.message);
      res.status(502);
      message = req.body?.action === 'confirm-broadcast'
        ? 'Could not verify the send result. Check Resend Broadcasts before trying again.'
        : 'Could not load the Resend recipient list. Try again.';
    }
  }
  res.render('admin/newsletter-draft', {
    subject, html: html + newsletterResend.unsubscribe, canSend, canSave, draftUrl, message,
    segments, recipientReview, confirmation, broadcastUrl,
    accepted: req.query.test === 'accepted'
  });
}

app.get('/admin/newsletter/draft/:id', requireLogin, renderNewsletterDraft);
app.post('/admin/newsletter/draft/:id', requireLogin, newsletterLimiter, renderNewsletterDraft);

app.get('/admin/newsletter/export', requireLogin, async (req, res) => {
  const subscribers = await newsletterSubscribers();
  const rows = subscribers.map(email => {
    const cell = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(email) ? "'" + email : email;
    return '"' + cell.replace(/"/g, '""') + '"';
  });
  res.set('Cache-Control', 'private, no-store');
  res.attachment('snap-and-snacks-subscribers.csv').send(['Email', ...rows].join('\r\n') + '\r\n');
});

app.post('/admin/newsletter/remove', requireLogin, async (req, res) => {
  const email = req.body?.email;
  if (typeof email !== 'string' || !email.trim() || email.length > 254) {
    return res.status(400).send('Choose a subscriber to remove.');
  }
  let removed;
  if (USE_MONGO) {
    removed = (await Message.deleteMany({ ...newsletterRecord, email })).deletedCount > 0;
  } else {
    const db = readDB();
    const subscribers = db.newsletter || [];
    db.newsletter = subscribers.filter(subscriber => subscriber !== email);
    removed = subscribers.length !== db.newsletter.length;
    if (removed) writeDB(db);
  }
  if (removed) syncNewsletterInBackground();
  res.redirect(303, removed ? '/admin/newsletter?removed=1' : '/admin/newsletter');
});

app.get('/privacy', (req, res) => res.render('privacy'));
app.get('/terms',   (req, res) => res.render('terms'));
app.get('/about', async (req, res) => {
  const posts = USE_MONGO
    ? await Post.find({ status: { $nin: unpublishedStatuses } }).select('id title slug category image pinned').sort({ id: -1 }).lean()
    : readDB().posts.filter(post => isPublicPost(post)).sort((a, b) => b.id - a.id);
  const picks = topics.map(topic => {
    const matching = posts.filter(post => post.category === topic.name);
    return matching.find(post => post.pinned) || matching[0];
  }).filter(Boolean);
  const stories = [...picks, ...posts.filter(post => !picks.includes(post))].slice(0, 3);
  res.render('about', { stories });
});
app.get('/contact', (req, res) => res.render('contact', { success: false, error: null, fields: {} }));

app.post('/contact', contactLimiter, csrfProtection, async (req, res) => {
  const name = cleanText(req.body?.name, 101);
  const email = cleanText(req.body?.email, 255);
  const message = cleanText(req.body?.message, 5001);
  const fields = { name, email, message };
  if (!name || name.length > 100 || !isValidEmail(email) || !message || message.length > 5000) {
    return res.status(400).render('contact', {
      success: false, fields, error: 'Enter a name, a valid email address, and a message within the length limits.'
    });
  }
  try {
    if (USE_MONGO) {
      await Message.create({ id: Date.now(), name: name.trim(), email: email.trim(), message: message.trim(), date: formatDate(new Date()), read: false });
      sendNotification(
        `📩 New contact message from ${escapeHtml(name)}`,
        `<h2>New message!</h2>
        <p><strong>Name:</strong> ${escapeHtml(name)}</p>
        <p><strong>Email:</strong> ${escapeHtml(email)}</p>
        <p><strong>Message:</strong> ${escapeHtml(message)}</p>
        <a href="https://snapandsnacks.com/admin/messages">View in admin →</a>`
      );
    } else {
      const db = readDB();
      if (!db.messages) db.messages = [];
      db.messages.push({ id: Date.now(), name: name.trim(), email: email.trim(), message: message.trim(), date: formatDate(new Date()), read: false });
      writeDB(db);
    }
    res.render('contact', { success: true });
  } catch (err) {
    res.status(503).render('contact', {
      success: false, fields, error: 'Your message could not be saved. Please try again.'
    });
  }
});

// ═══════════════════════════════════════════════════════════════════
// ADMIN ROUTES
// ═══════════════════════════════════════════════════════════════════

app.get('/admin/login', async (req, res) => {
  if (await hasAdminSession(req)) return res.redirect('/admin');
  res.render('admin/login', { error: null });
});

app.post('/admin/login', loginLimiter, async (req, res, next) => {
  const { username, password } = req.body;
  const admin = typeof username === 'string' && username && typeof password === 'string'
    ? await adminAccount(username) : null;
  if (!admin || !await bcrypt.compare(password, admin.password)) {
    return res.status(401).render('admin/login', { error: 'Wrong username or password.' });
  }
  startAdminSession(req, res, next, admin, admin.mfa?.secret ? 'pending' : 'password');
});

app.get('/admin/verify', (req, res) => {
  if (!(req.session.mfaExpires > Date.now())) return res.redirect('/admin/login');
  res.render('admin/verify', { error: null });
});

app.post('/admin/verify', loginLimiter, async (req, res, next) => {
  if (!(req.session.mfaExpires > Date.now())) return res.redirect('/admin/login');
  const admin = await adminAccount(req.session.adminUsername);
  const key = twoFactor.encryptionKey();
  if (admin && req.session.mfaPasswordVersion !== crypto.createHash('sha256').update(admin.password).digest('hex')) return res.redirect('/admin/login');
  if (!admin?.mfa?.secret || !key) return res.status(503).render('admin/verify', { error: 'Verification is unavailable. Check the server configuration.' });

  const code = typeof req.body.code === 'string' ? req.body.code.trim() : '';
  const secret = twoFactor.decryptSecret(admin.mfa.secret, key);
  const step = twoFactor.codeStep(twoFactor.authenticator(admin.username, secret), code);
  const recovery = /^[a-f0-9-]{24,27}$/i.test(code) ? twoFactor.recoveryHash(code) : null;
  const validStep = step !== null && step > admin.mfa.lastStep;
  const validRecovery = recovery && admin.mfa.recovery.includes(recovery);
  let consumed = false;
  if (validStep || validRecovery) {
    if (USE_MONGO) {
      const filter = { _id: admin._id, password: admin.password, 'mfa.secret': admin.mfa.secret };
      if (validStep) filter['mfa.lastStep'] = { $lt: step };
      else filter['mfa.recovery'] = recovery;
      const update = validStep ? { $set: { 'mfa.lastStep': step } } : { $pull: { 'mfa.recovery': recovery } };
      consumed = (await Admin.updateOne(filter, update)).modifiedCount === 1;
    } else {
      const db = readDB();
      if (validStep) db.admin.mfa.lastStep = step;
      else db.admin.mfa.recovery = db.admin.mfa.recovery.filter(hash => hash !== recovery);
      writeDB(db);
      consumed = true;
    }
  }
  if (!consumed) return res.status(401).render('admin/verify', { error: 'That code is invalid or has already been used.' });
  startAdminSession(req, res, next, admin, 'verified');
});

app.get('/admin/security', requireLogin, async (req, res) => {
  const admin = await adminAccount(req.session.adminUsername);
  const enabled = !!admin.mfa?.secret;
  const configured = !!twoFactor.encryptionKey();
  let qr = null;
  if (!enabled && configured) {
    if (!(req.session.mfaSetup?.expires > Date.now())) {
      req.session.mfaSetup = { secret: twoFactor.newSecret(), expires: Date.now() + 10 * 60 * 1000 };
    }
    qr = await QRCode.toDataURL(twoFactor.authenticator(admin.username, req.session.mfaSetup.secret).toString());
  }
  res.render('admin/security', { enabled, configured, qr, recovery: null, error: null });
});

app.post('/admin/security', requireLogin, loginLimiter, async (req, res, next) => {
  const admin = await adminAccount(req.session.adminUsername);
  const setup = req.session.mfaSetup;
  const key = twoFactor.encryptionKey();
  if (admin.mfa?.secret || !key || !(setup?.expires > Date.now())) return res.redirect('/admin/security');
  const { password, code } = req.body;
  const totp = twoFactor.authenticator(admin.username, setup.secret);
  const step = typeof code === 'string' ? twoFactor.codeStep(totp, code.trim()) : null;
  if (step === null || typeof password !== 'string' || !await bcrypt.compare(password, admin.password)) {
    const qr = await QRCode.toDataURL(totp.toString());
    return res.status(400).render('admin/security', { enabled: false, configured: true, qr, recovery: null, error: 'Check your password and authenticator code.' });
  }
  const recovery = twoFactor.recoveryCodes();
  const mfa = { secret: twoFactor.encryptSecret(setup.secret, key), lastStep: step, recovery: recovery.map(twoFactor.recoveryHash) };
  if (USE_MONGO) {
    const result = await Admin.updateOne({ _id: admin._id, password: admin.password, 'mfa.secret': { $exists: false } }, { $set: { mfa } });
    if (!result.modifiedCount) return res.redirect('/admin/security');
  } else {
    const db = readDB();
    if (db.admin.mfa?.secret || db.admin.password !== admin.password) return res.redirect('/admin/security');
    db.admin.mfa = mfa;
    writeDB(db);
  }
  req.session.regenerate(error => {
    if (error) return next(error);
    req.session.adminUsername = admin.username;
    req.session.loggedIn = true;
    req.session.mfaVerified = true;
    req.session.save(error => {
      if (error) return next(error);
      res.render('admin/security', { enabled: true, configured: true, qr: null, recovery, error: null });
    });
  });
});

app.get('/admin/logout', (req, res) => { req.session.destroy(); res.redirect('/admin/login'); });

app.get('/admin', requireLogin, async (req, res, next) => {
  try {
    let posts, drafts, scheduled, photoCount, unreadMessages;
    if (USE_MONGO) {
      posts    = await Post.find({ status: { $nin: unpublishedStatuses } }).sort({ id: -1 });
      drafts   = await Post.find({ status: 'draft' }).sort({ id: -1 });
      scheduled = await Post.find({ status: 'scheduled' }).sort({ scheduledAt: 1 });
      photoCount = await Gallery.countDocuments();
      unreadMessages = await Message.countDocuments({ read: false });
    } else {
      const db = readDB();
      posts    = db.posts.filter(p => isPublicPost(p)).reverse();
      drafts   = db.posts.filter(p => p.status === 'draft').reverse();
      scheduled = db.posts.filter(p => p.status === 'scheduled').sort((a, b) => a.scheduledAt - b.scheduledAt);
      photoCount = db.gallery.length;
      unreadMessages = (db.messages || []).filter(m => !m.read).length;
    }
    drafts.sort((a, b) => (b.editedAt || b.id) - (a.editedAt || a.id));
    const editorSave = req.session.editorSave;
    delete req.session.editorSave;
    res.render('admin/dashboard', { posts, drafts, scheduled, photoCount, unreadMessages, editorSave });
  } catch (err) { next(err); }
});

app.get('/admin/new', requireLogin, (req, res) => res.render('admin/form', { post: null, error: null }));

app.get('/admin/editor/gallery', requireLogin, async (req, res, next) => {
  try {
    const photos = USE_MONGO ? await Gallery.find().sort({ id: -1 }).lean() : readDB().gallery;
    res.set('Cache-Control', 'private, no-store').json(orderGallery(photos).map(({ id, src, caption, altText }) =>
      ({ id, src, label: caption || altText || 'Gallery photo' })));
  } catch (err) { next(err); }
});

app.post('/admin/editor/preview', requireLogin, express.json({ limit: '768kb' }), (req, res) => {
  const content = cleanText(req.body?.content, 100000);
  res.set('Cache-Control', 'private, no-store').json({ html: renderContent(content) });
});

async function selectedGalleryCover(value) {
  if (!value) return null;
  const id = Number(value);
  if (!Number.isSafeInteger(id)) throw new Error('Invalid gallery photo.');
  const photo = USE_MONGO ? await Gallery.findOne({ id }) : readDB().gallery.find(item => item.id === id);
  if (!photo) {
    const error = new Error('That gallery photo is no longer available. Choose another photo.');
    error.code = 'GALLERY_PHOTO_MISSING';
    throw error;
  }
  return photo.src;
}

function finishEditorSave(req, res, editorId) {
  const revision = cleanText(req.body.backupRevision, 80);
  req.session.editorSave = {
    editorId,
    revision: /^[a-z0-9-]+$/i.test(revision) ? revision : '',
    status: req.body.action === 'schedule' ? 'scheduled' : req.body.action === 'draft' ? 'draft' : 'published'
  };
  res.redirect(303, '/admin');
}

app.get('/admin/preview/:id', requireLogin, async (req, res, next) => {
  res.set({
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex',
    'Referrer-Policy': 'no-referrer'
  });
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id)) return res.status(404).render('404');
    const post = USE_MONGO
      ? await Post.findOne({ id, status: { $in: unpublishedStatuses } })
      : readDB().posts.find(p => p.id === id && !isPublicPost(p));
    if (!post) return res.status(404).render('404');
    renderPost(res, post, { isPreview: true });
  } catch (err) {
    next(err);
  }
});

app.post('/admin/new', requireLogin, uploadPost.any(), verifyImageUploads, async (req, res) => {
  const publication = publicationSettings(req.body);
  const title = cleanText(req.body.title, 160);
  let content = cleanText(req.body.content, 100000);
  const category = cleanText(req.body.category, 50);
  const tags = cleanText(req.body.tags, 500);
  const metaTitle = cleanText(req.body.metaTitle, 70);
  const metaDescription = cleanText(req.body.metaDescription, 160);
  const files = req.files || [];
  if (!publication) {
    await Promise.all(files.map(file => removeUploadFile(file.path)));
    return res.status(400).send('Choose a future publication date and time in Nepal time. Go back to continue editing.');
  }
  if (!title || !content) {
    await Promise.all(files.map(file => removeUploadFile(file.path)));
    return res.render('admin/form', { post: null, error: 'Title and content are required.' });
  }
  try {
    const galleryCover = await selectedGalleryCover(req.body.galleryCover);
    await uploadImages(files, 'snapandsnacks-posts', 'uploads');
    const featuredFile = files.find(f => f.fieldname === 'image');
    const inlineFiles  = files.filter(f => f.fieldname !== 'image');
    content = processInlineImages(content, inlineFiles);
    const postData = {
      id: Date.now(), title, content,
      category: category || 'Travel',
      tags: tags ? tags.split(',').map(t => t.trim()).filter(Boolean) : [],
      image: featuredFile ? featuredFile.uploadedSrc : galleryCover,
      editedAt: Date.now(),
      date: formatDate(new Date()), slug: slugify(title),
      ...publication, comments: [],
      metaTitle, metaDescription
    };
    if (USE_MONGO) {
      await Post.create(postData);
    } else {
      const db = readDB();
      db.posts.push(postData);
      writeDB(db);
    }
    finishEditorSave(req, res, 'new');
  } catch (err) {
    if (err.code === 'GALLERY_PHOTO_MISSING') {
      await Promise.all(files.map(file => removeUploadFile(file.path)));
      return res.status(400).send(err.message);
    }
    if (err.code === 'IMAGE_UPLOAD_FAILED') {
      return res.status(502).render('admin/form', { post: null, error: err.message });
    }
    res.render('admin/form', { post: null, error: 'Error creating post.' });
  }
});

app.get('/admin/edit/:id', requireLogin, async (req, res) => {
  try {
    const post = USE_MONGO
      ? await Post.findOne({ id: Number(req.params.id) })
      : readDB().posts.find(p => p.id === Number(req.params.id));
    if (!post) return res.redirect('/admin');
    res.render('admin/form', { post, error: null });
  } catch (err) { res.redirect('/admin'); }
});

app.post('/admin/edit/:id', requireLogin, uploadPost.any(), verifyImageUploads, async (req, res, next) => {
  const publication = publicationSettings(req.body);
  const title = cleanText(req.body.title, 160);
  let content = cleanText(req.body.content, 100000);
  const category = cleanText(req.body.category, 50);
  const tags = cleanText(req.body.tags, 500);
  const metaTitle = cleanText(req.body.metaTitle, 70);
  const metaDescription = cleanText(req.body.metaDescription, 160);
  const files = req.files || [];
  if (!publication) {
    await Promise.all(files.map(file => removeUploadFile(file.path)));
    return res.status(400).send('Choose a future publication date and time in Nepal time. Go back to continue editing.');
  }
  if (!title || !content) {
    await Promise.all(files.map(file => removeUploadFile(file.path)));
    return res.status(400).send('Title and content are required. Go back to continue editing.');
  }
  try {
    const galleryCover = await selectedGalleryCover(req.body.galleryCover);
    await uploadImages(files, 'snapandsnacks-posts', 'uploads');
    const featuredFile = files.find(f => f.fieldname === 'image');
    const inlineFiles  = files.filter(f => f.fieldname !== 'image');
    content = processInlineImages(content, inlineFiles);
    const id = Number(req.params.id);
    const data = {
      title, content, category: category || 'Travel',
      tags: tags ? tags.split(',').map(t => t.trim()).filter(Boolean) : [],
      ...publication, metaTitle, metaDescription, editedAt: Date.now()
    };
    if (featuredFile || galleryCover) data.image = featuredFile?.uploadedSrc || galleryCover;
    const previousSchedule = Number(req.body.previousSchedule);
    const filter = { id };
    if (publication.status === 'scheduled') filter.status = { $in: unpublishedStatuses };
    if (previousSchedule && publication.status !== 'published') {
      filter.status = 'scheduled';
      filter.scheduledAt = previousSchedule;
    }
    if (USE_MONGO) {
      const result = await Post.updateOne(filter, { $set: data });
      if (!result.matchedCount) return res.status(409).send('The post status changed. Reopen it from the dashboard.');
    } else {
      const db = readDB();
      const post = db.posts.find(item => item.id === id);
      if (!post || (publication.status === 'scheduled' && isPublicPost(post)) ||
          (filter.scheduledAt && (post.status !== 'scheduled' || post.scheduledAt !== previousSchedule))) {
        return res.status(409).send('The post status changed. Reopen it from the dashboard.');
      }
      Object.assign(post, data);
      writeDB(db);
    }
    finishEditorSave(req, res, String(Number(req.params.id)));
  } catch (err) {
    if (err.code === 'GALLERY_PHOTO_MISSING') {
      await Promise.all(files.map(file => removeUploadFile(file.path)));
      return res.status(400).send(err.message);
    }
    if (err.code === 'IMAGE_UPLOAD_FAILED') return next(err);
    res.redirect('/admin');
  }
});

app.post('/admin/publish/:id', requireLogin, async (req, res) => {
  if (USE_MONGO) {
    await Post.findOneAndUpdate({ id: Number(req.params.id) }, { status: 'published', scheduledAt: null });
  } else {
    const db = readDB();
    const post = db.posts.find(p => p.id === Number(req.params.id));
    if (post) { post.status = 'published'; post.scheduledAt = null; writeDB(db); }
  }
  res.redirect('/admin');
});

app.post('/admin/unschedule/:id', requireLogin, async (req, res) => {
  const id = Number(req.params.id);
  const scheduledAt = Number(req.body.scheduledAt);
  const draft = { status: 'draft', scheduledAt: null, editedAt: Date.now() };
  if (USE_MONGO) {
    const result = await Post.updateOne({ id, status: 'scheduled', scheduledAt }, { $set: draft });
    if (!result.matchedCount) return res.status(409).send('The schedule changed. Reopen the dashboard.');
  } else {
    const db = readDB();
    const post = db.posts.find(item => item.id === id && item.status === 'scheduled' && item.scheduledAt === scheduledAt);
    if (!post) return res.status(409).send('The schedule changed. Reopen the dashboard.');
    Object.assign(post, draft);
    writeDB(db);
  }
  res.redirect(303, '/admin');
});

app.post('/admin/pin/:id', requireLogin, async (req, res) => {
  if (USE_MONGO) {
    await Post.updateMany({}, { pinned: false });
    await Post.findOneAndUpdate({ id: Number(req.params.id) }, { pinned: true });
  } else {
    const db = readDB();
    db.posts.forEach(p => p.pinned = false);
    const post = db.posts.find(p => p.id === Number(req.params.id));
    if (post) post.pinned = true;
    writeDB(db);
  }
  res.redirect('/admin');
});

app.post('/admin/unpin/:id', requireLogin, async (req, res) => {
  if (USE_MONGO) {
    await Post.findOneAndUpdate({ id: Number(req.params.id) }, { pinned: false });
  } else {
    const db = readDB();
    const post = db.posts.find(p => p.id === Number(req.params.id));
    if (post) { post.pinned = false; writeDB(db); }
  }
  res.redirect('/admin');
});

app.post('/admin/delete/:id', requireLogin, async (req, res) => {
  if (USE_MONGO) {
    await Post.findOneAndDelete({ id: Number(req.params.id) });
  } else {
    const db = readDB();
    db.posts = db.posts.filter(p => p.id !== Number(req.params.id));
    writeDB(db);
  }
  res.redirect('/admin');
});

app.post('/admin/comment/reply/:postId/:commentId', requireLogin, async (req, res) => {
  const reply = cleanText(req.body.reply, 2000);
  if (!reply) return res.redirect(req.get('Referrer') || '/');
  if (USE_MONGO) {
    const post = await Post.findOne({ id: Number(req.params.postId) });
    if (post) {
      const comment = post.comments.find(c => c.id === Number(req.params.commentId));
      if (comment) comment.reply = reply.trim();
      await post.save();
    }
  } else {
    const db = readDB();
    const post = db.posts.find(p => p.id === Number(req.params.postId));
    if (post) {
      const comment = post.comments.find(c => c.id === Number(req.params.commentId));
      if (comment) comment.reply = reply.trim();
      writeDB(db);
    }
  }
  res.redirect(req.get('Referrer') || '/');
});

app.post('/admin/comment/delete/:postId/:commentId', requireLogin, async (req, res) => {
  if (USE_MONGO) {
    const post = await Post.findOne({ id: Number(req.params.postId) });
    if (post) {
      post.comments = post.comments.filter(c => c.id !== Number(req.params.commentId));
      await post.save();
    }
  } else {
    const db = readDB();
    const post = db.posts.find(p => p.id === Number(req.params.postId));
    if (post && post.comments) {
      post.comments = post.comments.filter(c => c.id !== Number(req.params.commentId));
      writeDB(db);
    }
  }
  res.redirect('/admin');
});

app.post('/admin/comment/approve/:postId/:commentId', requireLogin, async (req, res) => {
  if (USE_MONGO) {
    const post = await Post.findOne({ id: Number(req.params.postId) });
    if (post) {
      const comment = post.comments.find(c => c.id === Number(req.params.commentId));
      if (comment) comment.approved = true;
      post.markModified('comments');
      await post.save();
    }
  } else {
    const db = readDB();
    const post = db.posts.find(p => p.id === Number(req.params.postId));
    if (post && post.comments) {
      const comment = post.comments.find(c => c.id === Number(req.params.commentId));
      if (comment) comment.approved = true;
      writeDB(db);
    }
  }
  res.redirect('/admin');
});

app.get('/admin/gallery', requireLogin, async (req, res) => {
  const photos = USE_MONGO
    ? await Gallery.find().sort({ id: -1 })
    : [...readDB().gallery].reverse();
  res.render('admin/gallery', { photos: orderGallery(photos), saved: req.query.saved === '1' });
});

app.post('/admin/gallery/upload', requireLogin, uploadGallery.array('photos', 20), verifyImageUploads, async (req, res) => {
  const captions = req.body?.captions;
  const captionAt = index => cleanText(Array.isArray(captions) ? captions[index] : captions, 250);
  await uploadImages(req.files, 'snapandsnacks-gallery', 'gallery-uploads');
  const uploaded = req.files.map(file => file.uploadedSrc);

  if (USE_MONGO) {
    for (let i = 0; i < uploaded.length; i++) {
      await Gallery.create({
        id: Date.now() + i,
        src: uploaded[i],
        caption: captionAt(i),
        date: formatDate(new Date())
      });
    }
  } else {
    const db = readDB();
    uploaded.forEach((src, i) => {
      db.gallery.push({
        id: Date.now() + i,
        src: src,
        caption: captionAt(i),
        date: formatDate(new Date())
      });
    });
    writeDB(db);
  }
  res.redirect('/admin/gallery');
});

app.post('/admin/gallery/edit/:id', requireLogin, async (req, res) => {
  const fields = req.body || {};
  const order = cleanText(fields.displayOrder, 8);
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || (order && !/^[1-9]\d{0,5}$/.test(order))) {
    return res.status(400).send('Enter a whole display order between 1 and 999999, or leave it blank.');
  }
  const details = { caption: cleanText(fields.caption, 250) };
  if (Object.hasOwn(fields, 'altText')) details.altText = cleanText(fields.altText, 250);
  if (Object.hasOwn(fields, 'displayOrder')) details.displayOrder = order ? Number(order) : null;
  if (Object.hasOwn(fields, 'featured') || Object.hasOwn(fields, 'displayOrder')) details.featured = fields.featured === 'yes';
  let photo;
  if (USE_MONGO) {
    photo = await Gallery.findOneAndUpdate({ id }, { $set: details });
  } else {
    const db = readDB();
    photo = db.gallery.find(p => p.id === id);
    if (photo) { Object.assign(photo, details); writeDB(db); }
  }
  res.redirect(303, photo ? '/admin/gallery?saved=1' : '/admin/gallery');
});

app.post('/admin/gallery/delete/:id', requireLogin, async (req, res) => {
  if (USE_MONGO) {
    await Gallery.findOneAndDelete({ id: Number(req.params.id) });
  } else {
    const db = readDB();
    db.gallery = db.gallery.filter(p => p.id !== Number(req.params.id));
    writeDB(db);
  }
  res.redirect('/admin/gallery');
});

app.get('/admin/messages', requireLogin, async (req, res) => {
  let messages;
  if (USE_MONGO) {
    messages = await Message.find().sort({ id: -1 });
    await Message.updateMany({}, { read: true });
  } else {
    const db = readDB();
    messages = [...(db.messages || [])].reverse();
    messages.forEach(m => m.read = true);
    writeDB(db);
  }
  res.render('admin/messages', { messages });
});

app.post('/admin/messages/delete/:id', requireLogin, async (req, res) => {
  if (USE_MONGO) {
    await Message.findOneAndDelete({ id: Number(req.params.id) });
  } else {
    const db = readDB();
    db.messages = (db.messages || []).filter(m => m.id !== Number(req.params.id));
    writeDB(db);
  }
  res.redirect('/admin/messages');
});

app.get('/admin/password', requireLogin, (req, res) => {
  res.render('admin/password', { error: null, success: false });
});

app.post('/admin/password', requireLogin, async (req, res) => {
  const current = typeof req.body.current === 'string' ? req.body.current : '';
  const newpass = typeof req.body.newpass === 'string' ? req.body.newpass : '';
  const confirm = typeof req.body.confirm === 'string' ? req.body.confirm : '';
  try {
    let currentHash;
    if (USE_MONGO) {
      const admin = await Admin.findOne({});
      currentHash = admin.password;
    } else {
      currentHash = readDB().admin.password;
    }
    if (!bcrypt.compareSync(current, currentHash)) {
      return res.render('admin/password', { error: 'Current password is wrong.', success: false });
    }
    if (newpass.length < 12) {
      return res.render('admin/password', { error: 'New password must be at least 12 characters.', success: false });
    }
    if (newpass !== confirm) {
      return res.render('admin/password', { error: 'New passwords do not match.', success: false });
    }
    const hashed = bcrypt.hashSync(newpass, 10);
    if (USE_MONGO) {
      await Admin.findOneAndUpdate({}, { password: hashed });
    } else {
      const db = readDB();
      db.admin.password = hashed;
      writeDB(db);
    }
    res.render('admin/password', { error: null, success: true });
  } catch (err) { res.render('admin/password', { error: 'Something went wrong.', success: false }); }
});

// ─── Sitemap & Robots ─────────────────────────────────────────────
app.get('/sitemap.xml', async (req, res) => {
  const posts = USE_MONGO
    ? await Post.find({ status: { $nin: unpublishedStatuses } }).select('slug title tags')
    : readDB().posts.filter(p => isPublicPost(p));
  const paths = ['/', '/blog', '/nepal-trekking', '/gallery', '/about', '/contact', '/tags', '/archive', ...topics.map(topic => '/topics/' + topic.slug)];
  paths.push('/places', ...places.filter(place => posts.some(post => matchesPlace(post, place))).map(place => '/places/' + place.slug));
  const urls = paths.concat(posts.filter(post => post.slug).map(post => postPath(post.slug)));
  const entries = urls.map(url => '<url><loc>' + escapeHtml(siteOrigin + url) + '</loc></url>').join('\n');
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>`);
});

app.get('/robots.txt', (req, res) => {
  res.type('text/plain');
  res.send('User-agent: *\nAllow: /\nDisallow: /admin\nSitemap: ' + siteOrigin + '/sitemap.xml\n');
});

app.get('/health', (req, res) => {
  const ready = !USE_MONGO || mongoose.connection.readyState === 1;
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ok' : 'unavailable',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime())
  });
});

app.use((req, res) => res.status(404).render('404'));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.code === 'IMAGE_UPLOAD_FAILED') return res.status(502).send(err.message);
  if (err instanceof multer.MulterError) {
    return res.status(400).send(err.code === 'LIMIT_FILE_SIZE' ? 'Images must be 10 MB or smaller.' : 'Invalid file upload.');
  }
  const status = err.status;
  if (status === 404) return res.status(404).render('404');
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).send('Unable to process this request.');
  }
  console.error('Request failed:', err.code || err.name);
  res.status(500).render('500');
});

// ─── Start ────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
async function start() {
  if (USE_MONGO) {
    await mongoose.connect(process.env.MONGODB_URI);
    const admin = await Admin.findOne({});
    if (!admin) await Admin.create(initialAdmin());
  }
  setInterval(() => {
    checkPublicationSchedule()?.catch(err => console.error('Scheduled publication check failed:', err.name));
  }, 15000).unref();
  app.listen(PORT, () => {
    console.log('  ✅  Snap & Snack is live!');
    console.log('  🌍  Mode: ' + (USE_MONGO ? 'MongoDB' : 'Local JSON'));
    console.log('  🌍  Your blog  →  http://localhost:' + PORT);
    console.log('  🔧  Admin      →  http://localhost:' + PORT + '/admin');
  });
}
start().catch(async err => {
  console.error('Startup failed:', err.name);
  if (USE_MONGO) await mongoose.disconnect();
  process.exitCode = 1;
});
