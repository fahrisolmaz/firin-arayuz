/* Küçük MQTT 3.1.1 istemcisi (WebSocket üzerinden, QoS 0). Bağımlılık yok.
   Kullanım: const c = new MiniMqtt('wss://host:8084/mqtt', {username, password});
             c.onMessage = (topic, text) => {}; await c.connect(); c.subscribe('a/#'); c.publish('a/b', '{}'); */
'use strict';
class MiniMqtt {
  constructor(url, opts = {}) {
    this.url = url;
    this.o = Object.assign({ keepalive: 30, clientId: 'firin-pwa-' + Math.random().toString(16).slice(2, 10) }, opts);
    this.ws = null; this.buf = new Uint8Array(0); this.pid = 1; this.timer = null;
    this.onMessage = () => { }; this.onClose = () => { };
    this.connected = false;
  }
  static enc(s) { return new TextEncoder().encode(s); }
  static str(s) { const b = MiniMqtt.enc(s); const o = new Uint8Array(2 + b.length); o[0] = b.length >> 8; o[1] = b.length & 255; o.set(b, 2); return o; }
  static cat(...parts) { const n = parts.reduce((a, p) => a + p.length, 0); const o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; }
  static packet(first, body) {
    const len = []; let x = body.length;
    do { let d = x % 128; x = Math.floor(x / 128); if (x > 0) d |= 128; len.push(d); } while (x > 0);
    return MiniMqtt.cat(Uint8Array.of(first, ...len), body);
  }
  connect(timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      let done = false;
      const fail = e => { if (!done) { done = true; reject(e); } };
      try { this.ws = new WebSocket(this.url, ['mqtt']); } catch (e) { return fail(e); }
      this.ws.binaryType = 'arraybuffer';
      const to = setTimeout(() => { fail(new Error('Zaman aşımı')); try { this.ws.close(); } catch (e) { } }, timeoutMs);
      this.ws.onopen = () => {
        const o = this.o; let flags = 0x02; // clean session
        const pay = [MiniMqtt.str(o.clientId)];
        if (o.username) { flags |= 0x80; pay.push(MiniMqtt.str(o.username)); }
        if (o.password) { flags |= 0x40; pay.push(MiniMqtt.str(o.password)); }
        const vh = Uint8Array.of(0, 4, 77, 81, 84, 84, 4, flags, o.keepalive >> 8, o.keepalive & 255);
        this.ws.send(MiniMqtt.packet(0x10, MiniMqtt.cat(vh, ...pay)));
      };
      this.ws.onerror = () => fail(new Error('WebSocket hatası (adres/port/yol?)'));
      this.ws.onclose = ev => {
        clearTimeout(to); clearInterval(this.timer);
        const was = this.connected; this.connected = false;
        fail(new Error('Bağlantı kapandı (' + ev.code + ')'));
        if (was) this.onClose(ev);   // yalnız kurulmuş bağlantı koptuğunda
      };
      this.ws.onmessage = ev => {
        this.buf = MiniMqtt.cat(this.buf, new Uint8Array(ev.data));
        for (; ;) {
          const p = this._take(); if (!p) break;
          const type = p.h >> 4;
          if (type === 2) {           // CONNACK
            clearTimeout(to);
            const rc = p.b[1];
            if (rc === 0) {
              this.connected = true; done = true;
              this.timer = setInterval(() => this._send(Uint8Array.of(0xC0, 0)), this.o.keepalive * 1000 * 0.8);
              resolve();
            } else {
              const msg = { 1: 'protokol sürümü', 2: 'istemci kimliği', 3: 'sunucu kullanılamıyor', 4: 'kullanıcı adı/şifre hatalı', 5: 'yetkisiz' }[rc] || ('kod ' + rc);
              fail(new Error('Sunucu reddetti: ' + msg)); this.ws.close();
            }
          } else if (type === 3) {    // PUBLISH
            const qos = (p.h >> 1) & 3;
            const tl = (p.b[0] << 8) | p.b[1];
            const topic = new TextDecoder().decode(p.b.subarray(2, 2 + tl));
            let i = 2 + tl; if (qos > 0) i += 2;
            const text = new TextDecoder().decode(p.b.subarray(i));
            try { this.onMessage(topic, text, !!(p.h & 1)); } catch (e) { console.error(e); }
          }
        }
      };
    });
  }
  _take() {
    const b = this.buf; if (b.length < 2) return null;
    let mul = 1, len = 0, i = 1, d;
    do { if (i >= b.length) return null; d = b[i++]; len += (d & 127) * mul; mul *= 128; } while (d & 128);
    if (b.length < i + len) return null;
    const p = { h: b[0], b: b.slice(i, i + len) };
    this.buf = b.slice(i + len);
    return p;
  }
  _send(u8) { if (this.ws && this.ws.readyState === 1) this.ws.send(u8); }
  subscribe(topic) {
    const id = this.pid++ & 0xFFFF || 1;
    this._send(MiniMqtt.packet(0x82, MiniMqtt.cat(Uint8Array.of(id >> 8, id & 255), MiniMqtt.str(topic), Uint8Array.of(0))));
  }
  publish(topic, text, retain = false) {
    this._send(MiniMqtt.packet(0x30 | (retain ? 1 : 0), MiniMqtt.cat(MiniMqtt.str(topic), MiniMqtt.enc(text))));
  }
  close() { clearInterval(this.timer); try { this._send(Uint8Array.of(0xE0, 0)); this.ws.close(); } catch (e) { } this.connected = false; }
}
