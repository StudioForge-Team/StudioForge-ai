/**
 * Public settings for the StudioForge save project.
 *
 * The publishable key is designed to be shipped inside a client: it only identifies the project,
 * and every table and bucket is protected by row-level security. The save itself is encrypted on
 * this PC before it is uploaded, so neither this key nor the database can read it.
 */
export const SUPABASE_URL = "https://ednggklylktsbrnccjyh.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable__jTxfb07ioHKiQQLNBRR6Q_azCyJiBX";
