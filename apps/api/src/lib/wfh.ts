// Work from home (client, 1 Dec 2026): after office hours a rep may log in without a line and call their leads from
// their own phone. Open from 5:30 pm IST; the login lasts until midnight IST, then they log in again next evening.
const IST_OFFSET_S = 330 * 60;
export const WFH_FROM = "17:30";
const FROM_MIN = 17 * 60 + 30;

const istSecsOfDay = (d: Date) => (Math.floor(d.getTime() / 1000) + IST_OFFSET_S) % 86_400;
export const wfhOpen = (d = new Date()) => istSecsOfDay(d) >= FROM_MIN * 60;
/** Seconds left until midnight IST: how long a home login lasts. */
export const secsToIstMidnight = (d = new Date()) => 86_400 - istSecsOfDay(d);
