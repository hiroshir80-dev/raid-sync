import "./env.js";
import { Client, EmbedBuilder, Events, GatewayIntentBits, MessageFlags } from "discord.js";
import { openDb, resolveDbPath, STOCK_FIELDS } from "./db.js";

const { DISCORD_TOKEN } = process.env;
if (!DISCORD_TOKEN) {
  console.error("bot/.env に DISCORD_TOKEN を設定してください");
  process.exit(1);
}

const dbPath = resolveDbPath(process.env.DB_PATH);
const store = openDb(dbPath);

const fmtNum = (n) => Number(n || 0).toLocaleString("ja-JP");
const GOLD = 0xf0b341;

// 本人にだけ見えるエラー返信
const replyError = (interaction, text) =>
  interaction.reply({ content: `⚠ ${text}`, flags: MessageFlags.Ephemeral });

/* ---------- 各コマンド ---------- */

async function onLink(interaction) {
  const res = store.link(interaction.user.id, interaction.options.getString("name", true));
  if (res.error) return replyError(interaction, res.error);
  const note = res.previous ? `（「${res.previous.name}」から切り替えました）` : "";
  return interaction.reply({
    content: `✅ RAID SYNC の「${res.member.name}」と連携しました${note}\nこれで /在庫 から本数を入力できます。`,
    flags: MessageFlags.Ephemeral,
  });
}

async function onZaiko(interaction) {
  const patch = {};
  for (const { key } of STOCK_FIELDS) {
    const v = interaction.options.getInteger(key);
    if (v !== null) patch[key] = v;
  }
  if (!Object.keys(patch).length) {
    return replyError(interaction, "マガタマ・ツルギ・真共鳴・共鳴の、少なくともどれか1つを入力してください");
  }

  const member = store.linkedMember(interaction.user.id);
  if (!member) return replyError(interaction, "先に /連携（/link）で名前を連携してください");

  const raid = store.activeRaid();
  if (!raid) return replyError(interaction, "開催中のレイドがありません");

  const { before, after } = store.updateStock(member.id, raid.id, patch);
  const parts = STOCK_FIELDS.map(({ key, column, label }) => (key in patch
    ? `${label} ${fmtNum(before[column])} → ${fmtNum(after[column])}`
    : `${label} ${fmtNum(after[column])}`));

  return interaction.reply(`${member.name} さんの在庫を更新しました（${raid.name}）${parts.join(" / ")}`);
}

async function onIchiran(interaction) {
  const raid = store.activeRaid();
  if (!raid) return replyError(interaction, "開催中のレイドがありません");

  const { rows, total } = store.stockList(raid.id);
  const lines = rows.map((r) =>
    `**${r.name}**${r.isGM ? " ★" : ""}\n` +
    STOCK_FIELDS.map(({ key, label }) => `${label} \`${fmtNum(r[key])}\``).join("　"));
  let description = lines.join("\n") || "メンバーがいません";
  if (description.length > 4000) description = `${description.slice(0, 3990)}\n…`;

  const embed = new EmbedBuilder()
    .setColor(GOLD)
    .setTitle(`📦 ギルドの在庫｜${raid.name}`)
    .setDescription(description)
    .addFields(
      ...STOCK_FIELDS.map(({ key, label }) => ({ name: `合計 ${label}`, value: fmtNum(total[key]), inline: true })),
      { name: "人数", value: `${rows.length}人`, inline: true },
    )
    .setFooter({ text: `開催期間 ${raid.start} ${raid.start_time || "00:00"} 〜 ${raid.end} ${raid.end_time || "23:59"}` })
    .setTimestamp();

  return interaction.reply({ embeds: [embed] });
}

const handlers = { link: onLink, zaiko: onZaiko, ichiran: onIchiran };

/* ---------- 起動 ---------- */

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, (c) => {
  console.log(`RAID SYNC bot ready as ${c.user.tag}（DB: ${dbPath}）`);
  console.log(`参加中のサーバー：${c.guilds.cache.map((g) => `${g.name}(${g.id})`).join("、") || "なし"}`);
});

// 新しいサーバーに招待されたら記録する（心当たりのないサーバーに気づけるように）
client.on(Events.GuildCreate, (g) => console.log(`サーバーに参加しました：${g.name}(${g.id})`));

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isAutocomplete()) {
      if (interaction.commandName !== "link") return;
      const names = store.searchMemberNames(interaction.options.getFocused());
      return await interaction.respond(names.map((n) => ({ name: n, value: n })));
    }
    if (!interaction.isChatInputCommand()) return;
    const handler = handlers[interaction.commandName];
    if (handler) await handler(interaction);
  } catch (e) {
    console.error(e);
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      await replyError(interaction, "処理中にエラーが起きました。少し待ってからもう一度試してください").catch(() => {});
    }
  }
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => { client.destroy(); store.db.close(); process.exit(0); });
}

client.login(DISCORD_TOKEN);
