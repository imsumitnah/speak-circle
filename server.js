const express = require('express');
const crypto = require('crypto');
const http = require('http');
const { Server } = require('socket.io');
const Razorpay = require('razorpay');

const { DEMO, RAZORPAY_KEY_ID: KEY, RAZORPAY_KEY_SECRET: SECRET, RAZORPAY_PLAN_ID: PLAN } = process.env;
const demo = DEMO === 'true';
if (!demo && !(KEY && SECRET && PLAN)) throw new Error('Add Razorpay keys, or set DEMO=true');
const rzp = demo ? null : new Razorpay({ key_id: KEY, key_secret: SECRET });

const app = express();
app.use(express.json());
app.use(express.static('public'));
const server = http.createServer(app);
const io = new Server(server);

const hmac = s => crypto.createHmac('sha256', SECRET).update(s).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

app.get('/api/config', (req, res) => res.json({ demo, key: KEY }));

app.post('/api/subscribe', async (req, res) => {
  try {
    const sub = await rzp.subscriptions.create({ plan_id: PLAN, total_count: 12 });
    res.json({ id: sub.id });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Payment could not start' }); }
});

app.post('/api/verify', (req, res) => {
  const { razorpay_payment_id: p, razorpay_subscription_id: s, razorpay_signature: sig } = req.body;
  if (demo || !same(hmac(`${p}|${s}`), String(sig))) return res.status(400).json({ error: 'Payment not verified' });
  res.json({ token: `${s}.${hmac('token:' + s)}` });
});

async function paid(token) {
  if (demo) return true;
  const [id, sig] = String(token).split('.');
  if (!sig || !same(hmac('token:' + id), sig)) return false;
  try { return (await rzp.subscriptions.fetch(id)).status === 'active'; } catch { return false; }
}

const MAX = 6;
const members = room => [...(io.sockets.adapter.rooms.get(room) || [])];
const roomList = () => [...io.sockets.adapter.rooms.keys()]
  .filter(r => r.startsWith('room:'))
  .map(r => ({ name: r.slice(5), count: members(r).length }));

io.on('connection', socket => {
  socket.emit('rooms', roomList());

  socket.on('join', async ({ room, name, token } = {}, reply) => {
    if (typeof reply !== 'function') return;
    room = String(room || '').trim().slice(0, 40);
    if (!room) return reply({ error: 'Enter a room name' });
    if (!(await paid(token))) return reply({ error: 'You need an active subscription. If you just paid, wait a minute and try again.' });
    const key = 'room:' + room;
    if (socket.data.room) return reply({ error: 'Leave your current room first' });
    if (members(key).length >= MAX) return reply({ error: 'This room is full' });
    socket.data = { room: key, name: String(name || 'Guest').slice(0, 30) };
    const peers = members(key).map(id => ({ id, name: io.sockets.sockets.get(id).data.name }));
    socket.join(key);
    socket.to(key).emit('joined', { id: socket.id, name: socket.data.name });
    reply({ peers });
    io.emit('rooms', roomList());
  });

  socket.on('signal', ({ to, data } = {}) => {
    if (socket.data.room && members(socket.data.room).includes(to)) io.to(to).emit('signal', { from: socket.id, data });
  });

  socket.on('disconnect', () => {
    if (socket.data.room) socket.to(socket.data.room).emit('left', socket.id);
    io.emit('rooms', roomList());
  });
});

server.listen(process.env.PORT || 3000, () => console.log('Running'));
