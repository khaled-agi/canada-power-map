// Only here so a phone can show a notice about a saved place while the page is open: opening the
// notice brings that place up. It stores nothing and never changes how the page loads.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? './', self.registration.scope).href;
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then((list) => (list[0] ? list[0].navigate(url).then((c) => c?.focus()) : self.clients.openWindow(url))));
});
