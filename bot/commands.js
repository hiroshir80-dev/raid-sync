import { SlashCommandBuilder } from "discord.js";
import { STOCK_FIELDS } from "./db.js";

const zaiko = new SlashCommandBuilder()
  .setName("zaiko")
  .setNameLocalizations({ ja: "在庫" })
  .setDescription("開催中のレイドのマガタマ・ツルギ・真共鳴・共鳴の数を更新します");
for (const { key, label } of STOCK_FIELDS) {
  zaiko.addIntegerOption((o) => o
    .setName(key)
    .setNameLocalizations({ ja: label })
    .setDescription(`${label}の数`)
    .setMinValue(0));
}

export const commands = [
  new SlashCommandBuilder()
    .setName("link")
    .setNameLocalizations({ ja: "連携" })
    .setDescription("Discord アカウントと RAID SYNC のメンバー名を連携します")
    .addStringOption((o) => o
      .setName("name")
      .setNameLocalizations({ ja: "名前" })
      .setDescription("RAID SYNC に登録しているメンバー名")
      .setRequired(true)
      .setAutocomplete(true)),

  zaiko,

  new SlashCommandBuilder()
    .setName("ichiran")
    .setNameLocalizations({ ja: "一覧" })
    .setDescription("開催中のレイドのギルド全員の在庫を表示します"),
];
