// Work from home (client, 1 Dec 2026): after office hours a rep may log in without a line and call their leads from
// their own phone. Open from 5:30 pm IST, and all day on Sunday (client, 17 Dec 2026); the login lasts until midnight IST.
const IST_OFFSET_S = 330 * 60;
export const WFH_FROM = "17:30";
const FROM_MIN = 17 * 60 + 30;

const istSecsOfDay = (d: Date) => (Math.floor(d.getTime() / 1000) + IST_OFFSET_S) % 86_400;
const istSunday = (d: Date) => new Date(d.getTime() + IST_OFFSET_S * 1000).getUTCDay() === 0;
export const wfhOpen = (d = new Date()) => istSunday(d) || istSecsOfDay(d) >= FROM_MIN * 60;
/** Seconds left until midnight IST: how long a home login lasts. */
export const secsToIstMidnight = (d = new Date()) => 86_400 - istSecsOfDay(d);
