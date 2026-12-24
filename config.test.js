// Public connection settings. The publishable key is meant to be public: what anyone can
// read or change is decided by Row Level Security in the database (see sql/), not by this key.
window.APP_CFG = {
  env: 'test',
  url: 'https://ttrvvcylwfsdifsqodgp.supabase.co',
  key: 'sb_publishable_ruiSIg9L7MoLqyKf9fTtrA_AtvO5FrP',
  // public half of the Web Push key pair (the private half is a Supabase function secret)
  vapid: 'BL5RD-f8FlvBa7G4PHpLsoSkj3OiPN53UQuN7XHRuvkpi6vMVWZWqTUQJR6OybCsSH2vKldjfp0VE_BOVBg8r6w'
};
