// Public connection settings. The publishable key is meant to be public: what anyone can
// read or change is decided by Row Level Security in the database (see sql/), not by this key.
window.APP_CFG = {
  env: 'prod',
  url: 'https://dtnqmpwkagnrzdofhgst.supabase.co',
  key: 'sb_publishable_JKA7--tRBV2ugjaqp917TQ_CKU7EPg8',
  // public half of the Web Push key pair (the private half is a Supabase function secret)
  vapid: 'BDb_-ae8ddAleC1zOBOZJeTmOXUmx-GZO2uKrEuJ9wNSWdXTu-JP1jlfMy2CIJSCtslwAHGhafhKIUNoJ0jprnU'
};
