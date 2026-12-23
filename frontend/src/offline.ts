// The installed app opens without a connection. public/sw.js says what it keeps.
if (import.meta.env.PROD) navigator.serviceWorker?.register("/sw.js").catch(() => {}); // only makes it slower
