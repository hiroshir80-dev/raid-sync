import "./env.js";
import { REST, Routes } from "discord.js";
import { commands } from "./commands.js";

const { DISCORD_TOKEN, CLIENT_ID } = process.env;
if (!DISCORD_TOKEN || !CLIENT_ID) {
  console.error("bot/.env に DISCORD_TOKEN・CLIENT_ID を設定してください");
  process.exit(1);
}

const rest = new REST().setToken(DISCORD_TOKEN);

// グローバルコマンドとして登録する（Bot が入っているすべてのサーバーで使える）
const data = await rest.put(Routes.applicationCommands(CLIENT_ID), {
  body: commands.map((c) => c.toJSON()),
});
console.log(`${data.length}個のコマンドを全サーバー共通で登録しました：${data.map((c) => `/${c.name}`).join(" ")}`);

// 以前のギルドコマンドが残っていると同じコマンドが2つ並ぶので、各サーバーから消す
const guilds = await rest.get(Routes.userGuilds());
for (const g of guilds) {
  const old = await rest.get(Routes.applicationGuildCommands(CLIENT_ID, g.id));
  if (old.length) {
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, g.id), { body: [] });
    console.log(`「${g.name}」に残っていた古いコマンド ${old.length}個を削除しました`);
  }
}
console.log(`Bot が入っているサーバー：${guilds.map((g) => g.name).join("、") || "なし"}`);
