import fs from "node:fs";

const APP_ID = "1973530"; // AppID của Limbus Company (dùng cho avatar fallback)
const TWITTER_USER = "LimbusCompany_B";
const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
const ROLE_ID = "1564306759814873219"; // Role ID của pm news
const STATE_FILE = "./last_news.json";

// Danh sách các cổng RSS dự phòng để lấy trực tiếp tweet của @LimbusCompany_B
const TWITTER_RSS_MIRRORS = [
  `https://nitter.privacyredirect.com/${TWITTER_USER}/rss`,
  `https://nitter.poast.org/${TWITTER_USER}/rss`,
  `https://nitter.lucabased.xyz/${TWITTER_USER}/rss`,
  `https://nitter.net/${TWITTER_USER}/rss`,
  `https://rsshub.app/twitter/user/${TWITTER_USER}`,
];

function decodeHtml(str) {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function normalizeImageUrl(rawUrl) {
  if (!rawUrl) return null;
  // Chuyển các link ảnh proxy của Nitter về link ảnh gốc của Twitter (pbs.twimg.com) để Discord luôn tải được nét nhất
  if (rawUrl.includes("/pic/")) {
    const encodedPath = rawUrl.split("/pic/")[1];
    const decoded = decodeURIComponent(encodedPath);
    if (decoded.startsWith("media/")) {
      return `https://pbs.twimg.com/${decoded}`;
    }
    if (decoded.startsWith("http")) {
      return decoded;
    }
  }
  return rawUrl;
}

async function fetchTweets() {
  for (const rssUrl of TWITTER_RSS_MIRRORS) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);

      const res = await fetch(rssUrl, {
        signal: controller.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          Accept: "application/rss+xml, application/xml, text/xml, */*",
        },
      });
      clearTimeout(timeout);

      if (!res.ok) continue;
      const xml = await res.text();
      if (!xml.includes("<item>")) continue;

      const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
        const block = m[1];
        const rawLink = decodeHtml((block.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? "").trim());
        const rawGuid = decodeHtml((block.match(/<guid[^>]*>([\s\S]*?)<\/guid>/)?.[1] ?? rawLink).trim());
        const pubDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? "";
        const rawDesc = decodeHtml(block.match(/<description>([\s\S]*?)<\/description>/)?.[1] ?? "");

        // Tách ảnh đính kèm trong tweet
        const imgMatch = rawDesc.match(/<img[^>]+src=["']([^"']+)["']/i);
        const imageUrl = normalizeImageUrl(imgMatch?.[1] ?? null);

        // Làm sạch nội dung text của tweet, giữ nguyên xuống dòng và hashtags
        let cleanText = rawDesc
          .replace(/<br\s*\/?>/gi, "\n")
          .replace(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
            // Đổi link nitter trong bài về x.com nếu có
            const fixedHref = href.replace(/https?:\/\/nitter\.[^/]+/i, "https://x.com");
            return text.startsWith("http") || text.includes("...") ? fixedHref : text;
          })
          .replace(/<[^>]+>/g, "")
          .replace(/\n{3,}/g, "\n\n")
          .trim();

        // Giới hạn độ dài an toàn cho Discord Embed (tối đa 4096 ký tự)
        if (cleanText.length > 3500) {
          cleanText = cleanText.slice(0, 3500).trim() + "...";
        }

        // Chuẩn hóa link tweet về x.com và lấy Tweet ID duy nhất
        const tweetUrl = rawLink
          .replace(/https?:\/\/[^/]+/, "https://x.com")
          .split("#")[0];
        const statusIdMatch = (tweetUrl || rawGuid).match(/status\/(\d+)/);
        const tweetId = statusIdMatch ? statusIdMatch[1] : tweetUrl;

        return {
          id: tweetId,
          text: cleanText,
          url: tweetUrl,
          imageUrl,
          date: pubDate ? new Date(pubDate).getTime() : Date.now(),
        };
      });

      if (items.length > 0) {
        console.log(`Đã lấy được ${items.length} tweet từ: ${rssUrl}`);
        return items;
      }
    } catch {
      // Bỏ qua mirror bị lỗi/timeout và tự động chuyển sang mirror tiếp theo
    }
  }

  console.log("Tạm thời các cổng RSS Twitter/X đều đang bận, thử lại ở lượt sau.");
  return [];
}

async function postToDiscord(tweet) {
  const embed = {
    author: {
      name: "Limbus Company (@LimbusCompany_B)",
      icon_url: `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${APP_ID}/header.jpg`,
      url: `https://x.com/${TWITTER_USER}`,
    },
    title: "Tweeted",
    url: tweet.url,
    description: `${tweet.text}\n\n${tweet.url}`,
    color: 1942002, // Màu xanh Twitter chuẩn như mẫu FeedShift
    footer: {
      text: "X (Twitter) • @LimbusCompany_B",
    },
    timestamp: new Date(tweet.date).toISOString(),
  };

  if (tweet.imageUrl) {
    embed.image = { url: tweet.imageUrl };
  }

  const payload = {
    username: "Carmen",
    avatar_url: "https://i.pinimg.com/736x/d6/66/b2/d666b2606bc9785c6c71ddb7d3f6aa2d.jpg",
    content: `<@&${ROLE_ID}>`,
    allowed_mentions: {
      roles: [ROLE_ID],
    },
    embeds: [embed],
  };

  const res = await fetch(DISCORD_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw new Error(`Discord Webhook lỗi ${res.status}: ${await res.text()}`);
  }
}

function getLastTweetId() {
  if (!fs.existsSync(STATE_FILE)) return null;
  const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  return parsed.lastTweetId ?? null;
}

function saveLastTweetId(id) {
  fs.writeFileSync(STATE_FILE, JSON.stringify({ lastTweetId: id }, null, 2));
}

async function run() {
  if (!DISCORD_WEBHOOK_URL) {
    throw new Error("Thiếu biến môi trường DISCORD_WEBHOOK_URL");
  }

  const tweets = await fetchTweets();
  if (tweets.length === 0) return;

  const lastId = getLastTweetId();

  // Lần đầu chuyển sang Twitter: đăng 1 tweet mới nhất và lưu mốc ID
  if (!lastId) {
    await postToDiscord(tweets[0]);
    saveLastTweetId(tweets[0].id);
    console.log("Khởi tạo thành công & đã đăng tweet mới nhất:", tweets[0].url);
    return;
  }

  const newTweets = [];
  for (const tweet of tweets) {
    if (tweet.id === lastId) break;
    newTweets.push(tweet);
  }

  if (newTweets.length === 0) {
    console.log("Chưa có tweet mới từ @LimbusCompany_B.");
    return;
  }

  for (const tweet of newTweets.reverse()) {
    await postToDiscord(tweet);
    saveLastTweetId(tweet.id);
    console.log("Đã đăng tweet mới:", tweet.url);
  }
}

run();
