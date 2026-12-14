/* Web (iPhone) version settings. The Android app ignores this.
   Price relays are tried in order. Put your own Cloudflare helper first when you have one:
   'https://stock-paper-prices.<name>.workers.dev/?url=' */
window.PRICE_PROXIES = [
  'https://corsproxy.io/?url=',
  'https://api.allorigins.win/raw?url=',
  'https://api.codetabs.com/v1/proxy/?quest=',
  'https://thingproxy.freeboard.io/fetch/',
];
