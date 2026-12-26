/**
 * THEPRIMES TICKET - Modern Discord Ticket Bot
 */

const { Client, GatewayIntentBits, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, ModalBuilder, TextInputBuilder, TextInputStyle, REST, Routes, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, PermissionFlagsBits } = require('discord.js');
const fs = require('fs');
const path = require('path');

require('dotenv').config();

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const CONFIG_PATH = path.join(__dirname, 'ticket-config.json');
const DEFAULT_CONFIG = {
    ticketCategory: process.env.TICKET_CATEGORY || 'tickets',
    supportRole: process.env.SUPPORT_ROLE || 'Support',
    claimRole: process.env.CLAIM_ROLE || 'Claimer',
    minTicketInterval: parseInt(process.env.MIN_TICKET_INTERVAL || '300', 10),
    template: process.env.TICKET_TEMPLATE || '',
};
let CONFIG = { ...DEFAULT_CONFIG };

function loadConfig() {
    try {
        if (fs.existsSync(CONFIG_PATH)) {
            const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
            CONFIG = { ...DEFAULT_CONFIG, ...saved };
        }
    } catch (e) { console.error('[THEPRIMES] load config error:', e); }
}
function saveConfig() {
    try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(CONFIG, null, 2)); }
    catch (e) { console.error('[THEPRIMES] save config error:', e); }
}
loadConfig();

const openTickets = new Map();
function isAdmin(interaction) { return interaction.memberPermissions && interaction.memberPermissions.has(PermissionFlagsBits.Administrator); }

client.once(Events.ClientReady, c => {
    console.log(`[THEPRIMES] Logged in as ${c.user.tag}!`);
    c.user.setActivity('ThePrimes Tickets', { type: 3 });
});

client.on(Events.InteractionCreate, async interaction => {
    try {
        if (interaction.isChatInputCommand()) {
            if (interaction.commandName === 'ticket') return handleTicketCommand(interaction);
            if (interaction.commandName === 'setup') return handleSetupCommand(interaction);
            if (interaction.commandName === 'panel') return handlePanelCommand(interaction);
            if (interaction.commandName === 'closeticket') return handleCloseCommand(interaction);
        }
        if (interaction.isModalSubmit() && interaction.customId.startsWith('ticket_modal_')) return handleModalSubmission(interaction);
        if (interaction.isButton() && interaction.customId.startsWith('ticket_')) return handleTicketButton(interaction);
        if (interaction.isButton()) {
            if (interaction.customId === 'close_ticket') return handleCloseButton(interaction);
            if (interaction.customId === 'claim_ticket') return handleClaimButton(interaction);
        }
        if (interaction.isStringSelectMenu() && interaction.customId.startsWith('setup_')) return handleSetupSelect(interaction);
    } catch (err) {
        console.error('[THEPRIMES] Interaction error:', err);
        if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: 'An error occurred.', ephemeral: true }).catch(() => {});
    }
});

const TICKET_TYPES = {
    general: { label: 'General Support', color: ButtonStyle.Success, emoji: '💬' },
    guild: { label: 'Guild Apply', color: ButtonStyle.Danger, emoji: '⚔️' },
    staff: { label: 'Staff Apply', color: ButtonStyle.Primary, emoji: '🛡️' },
    other: { label: 'Other Ticket', color: ButtonStyle.Secondary, emoji: '📩' },
};

async function handleTicketButton(interaction) {
    const type = interaction.customId.replace('ticket_', '');
    if (!TICKET_TYPES[type]) return;
    const modal = new ModalBuilder().setCustomId(`ticket_modal_${type}`).setTitle(TICKET_TYPES[type].label);
    const subject = new TextInputBuilder().setCustomId('subject').setLabel('Subject').setStyle(TextInputStyle.Short).setRequired(true);
    const description = new TextInputBuilder().setCustomId('description').setLabel('Description').setStyle(TextInputStyle.Paragraph).setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(subject), new ActionRowBuilder().addComponents(description));

    if (type === 'guild') {
        const ign = new TextInputBuilder().setCustomId('ign').setLabel('In-Game Name (IGN)').setStyle(TextInputStyle.Short).setRequired(true);
        const tier = new TextInputBuilder().setCustomId('tier').setLabel('What is your tier?').setStyle(TextInputStyle.Short).setRequired(true);
        const hours = new TextInputBuilder().setCustomId('hours').setLabel('How many hours are you active?').setStyle(TextInputStyle.Short).setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(ign), new ActionRowBuilder().addComponents(tier), new ActionRowBuilder().addComponents(hours));
    } else {
        const priority = new TextInputBuilder().setCustomId('priority').setLabel('Priority (Low/Medium/High)').setStyle(TextInputStyle.Short).setRequired(false);
        modal.addComponents(new ActionRowBuilder().addComponents(priority));
    }
    await interaction.showModal(modal);
}

async function handleTicketCommand(interaction) {
    // default to general support modal
    const modal = new ModalBuilder().setCustomId('ticket_modal_general').setTitle('General Support');
    const subject = new TextInputBuilder().setCustomId('subject').setLabel('Subject').setStyle(TextInputStyle.Short).setRequired(true);
    const description = new TextInputBuilder().setCustomId('description').setLabel('Description').setStyle(TextInputStyle.Paragraph).setRequired(true);
    const priority = new TextInputBuilder().setCustomId('priority').setLabel('Priority (Low/Medium/High)').setStyle(TextInputStyle.Short).setRequired(false);
    modal.addComponents(new ActionRowBuilder().addComponents(subject), new ActionRowBuilder().addComponents(description), new ActionRowBuilder().addComponents(priority));
    await interaction.showModal(modal);
}

async function handleModalSubmission(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const type = interaction.customId.replace('ticket_modal_', '');
    const userId = interaction.user.id;
    const guild = interaction.guild;
    const subject = interaction.fields.getTextInputValue('subject');
    const description = interaction.fields.getTextInputValue('description');

    if (!global._lastTicket) global._lastTicket = new Map();
    const prev = global._lastTicket.get(userId);
    const now = Date.now();
    if (prev && (now - prev) < CONFIG.minTicketInterval * 1000) {
        return interaction.editReply({ content: `Please wait ${Math.ceil((CONFIG.minTicketInterval * 1000 - (now - prev)) / 1000)}s before creating another ticket.` });
    }
    global._lastTicket.set(userId, now);

    const everyoneRole = guild.roles.everyone;
    let category = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name.toLowerCase() === CONFIG.ticketCategory.toLowerCase());
    if (!category) category = await guild.channels.create({ name: CONFIG.ticketCategory, type: ChannelType.GuildCategory });

    const ticketName = `ticket-${interaction.user.username}`.toLowerCase().replace(/[^a-z0-9-]/g, '');
    const channel = await guild.channels.create({
        name: ticketName, type: ChannelType.GuildText, parent: category.id,
        permissionOverwrites: [
            { id: everyoneRole.id, deny: ['ViewChannel'] },
            { id: interaction.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'AttachFiles'] },
        ],
    });
    const supportRole = guild.roles.cache.find(r => r.name === CONFIG.supportRole);
    if (supportRole) await channel.permissionOverwrites.create(supportRole.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });

    openTickets.set(channel.id, { userId, subject, type, createdAt: new Date() });

    const embed = new EmbedBuilder().setColor('#5865F2').setTitle(`🎫 ${TICKET_TYPES[type]?.label || 'Ticket'}: ${subject}`).setDescription(description).setTimestamp();
    embed.addFields({ name: 'User', value: `<@${interaction.user.id}>`, inline: true });
    embed.addFields({ name: 'Type', value: TICKET_TYPES[type]?.label || type, inline: true });

    if (type === 'guild') {
        const ign = interaction.fields.getTextInputValue('ign');
        const tier = interaction.fields.getTextInputValue('tier');
        const hours = interaction.fields.getTextInputValue('hours');
        embed.addFields(
            { name: 'IGN', value: ign, inline: true },
            { name: 'Tier', value: tier, inline: true },
            { name: 'Hours Active', value: hours, inline: true },
        );
        await channel.send(`**Guild Application**\nIGN: ${ign}\nTier: ${tier}\nHours Active: ${hours}`);
    } else {
        const priority = interaction.fields.getTextInputValue('priority') || 'Medium';
        embed.addFields({ name: 'Priority', value: priority, inline: true });
    }

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('close_ticket').setLabel('Close').setStyle(ButtonStyle.Danger).setEmoji('❌'),
        new ButtonBuilder().setCustomId('claim_ticket').setLabel('Claim').setStyle(ButtonStyle.Primary).setEmoji('🙋'),
    );
    await channel.send({ embeds: [embed], components: [row] });
    await interaction.editReply({ content: `Ticket created: ${channel}` });
}

async function handleSetupCommand(interaction) {
    if (!isAdmin(interaction)) return interaction.reply({ content: 'Admin only.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    const guild = interaction.guild;
    const categories = guild.channels.cache.filter(c => c.type === ChannelType.GuildCategory).first(25);
    const roles = guild.roles.cache.filter(r => r.name !== '@everyone').first(25);

    const catOptions = categories.size ? categories.map(c => new StringSelectMenuOptionBuilder().setLabel(c.name).setValue(c.id)) : [new StringSelectMenuOptionBuilder().setLabel('No categories').setValue('none')];
    const roleOptions = roles.size ? roles.map(r => new StringSelectMenuOptionBuilder().setLabel(r.name).setValue(r.id)) : [new StringSelectMenuOptionBuilder().setLabel('No roles').setValue('none')];
    const rateOptions = ['60','120','300','600','0'].map(v => new StringSelectMenuOptionBuilder().setLabel(v === '0' ? 'Disabled' : `${v}s`).setValue(v));

    const embed = new EmbedBuilder().setColor('#5865F2').setTitle('⚙️ THEPRIMES TICKET — Setup').setDescription('Select options. Changes save immediately.')
        .addFields(
            { name: 'Category', value: CONFIG.ticketCategory, inline: true },
            { name: 'Support Role', value: CONFIG.supportRole, inline: true },
            { name: 'Claim Role', value: CONFIG.claimRole, inline: true },
            { name: 'Rate Limit', value: `${CONFIG.minTicketInterval}s`, inline: true },
        );

    const rows = [
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('setup_category').setPlaceholder('Ticket Category').addOptions(catOptions)),
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('setup_support_role').setPlaceholder('Support Role').addOptions(roleOptions)),
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('setup_claim_role').setPlaceholder('Claim Role').addOptions(roleOptions)),
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('setup_rate_limit').setPlaceholder('Rate Limit').addOptions(rateOptions)),
    ];
    await interaction.editReply({ embeds: [embed], components: rows });
}

async function handleSetupSelect(interaction) {
    if (!isAdmin(interaction)) return interaction.reply({ content: 'Admin only.', ephemeral: true });
    const value = interaction.values[0];
    if (interaction.customId === 'setup_category') {
        const ch = interaction.guild.channels.cache.get(value);
        CONFIG.ticketCategory = ch ? ch.name : value;
    } else if (interaction.customId === 'setup_support_role') {
        const r = interaction.guild.roles.cache.get(value);
        CONFIG.supportRole = r ? r.name : value;
    } else if (interaction.customId === 'setup_claim_role') {
        const r = interaction.guild.roles.cache.get(value);
        CONFIG.claimRole = r ? r.name : value;
    } else if (interaction.customId === 'setup_rate_limit') {
        CONFIG.minTicketInterval = parseInt(value, 10);
    }
    saveConfig();
    await interaction.reply({ content: '✅ Saved.', ephemeral: true });
}

async function handlePanelCommand(interaction) {
    if (!isAdmin(interaction)) return interaction.reply({ content: 'Admin only.', ephemeral: true });
    const embed = new EmbedBuilder().setColor('#5865F2').setTitle('🎫 Support Tickets').setDescription('Click a button below to create a ticket.');
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket_general').setLabel('General Support').setStyle(ButtonStyle.Success).setEmoji('💬'),
        new ButtonBuilder().setCustomId('ticket_guild').setLabel('Guild Apply').setStyle(ButtonStyle.Danger).setEmoji('⚔️'),
        new ButtonBuilder().setCustomId('ticket_staff').setLabel('Staff Apply').setStyle(ButtonStyle.Primary).setEmoji('🛡️'),
        new ButtonBuilder().setCustomId('ticket_other').setLabel('Other Ticket').setStyle(ButtonStyle.Secondary).setEmoji('📩'),
    );
    await interaction.channel.send({ embeds: [embed], components: [row] });
    await interaction.reply({ content: 'Panel posted.', ephemeral: true });
}

async function handleCloseCommand(interaction) { return handleCloseButton(interaction); }

async function handleCloseButton(interaction) {
    const channel = interaction.channel;
    const info = openTickets.get(channel.id);
    if (!info) return interaction.reply({ content: 'Not a ticket channel.', ephemeral: true });
    await interaction.reply({ content: 'Closing ticket in 3s...', ephemeral: true });
    try {
        const msgs = await channel.messages.fetch({ limit: 100 });
        let content = `# Transcript ${channel.name}\n\n`;
        for (const [, m] of msgs) content += `[${m.createdAt.toISOString()}] ${m.author.tag}: ${m.content || '(empty)'}\n`;
        const dir = path.join(__dirname, 'transcripts');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${channel.name}.txt`), content);
    } catch (e) { console.error(e); }
    setTimeout(() => { channel.delete().catch(() => {}); openTickets.delete(channel.id); }, 3000);
}

async function handleClaimButton(interaction) {
    const channel = interaction.channel;
    if (!openTickets.get(channel.id)) return interaction.reply({ content: 'Not a ticket channel.', ephemeral: true });
    const claimRole = interaction.guild.roles.cache.find(r => r.name === CONFIG.claimRole);
    if (!claimRole) return interaction.reply({ content: 'Claim role not configured.', ephemeral: true });
    await interaction.member.roles.add(claimRole).then(() => interaction.reply({ content: `✅ Claimed. Role ${claimRole.name} added.`, ephemeral: true }))
        .catch(err => { console.error(err); interaction.reply({ content: 'Failed to add claim role.', ephemeral: true }); });
}

client.once(Events.ClientReady, async c => {
    try {
        const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
        const commands = [
            { name: 'ticket', description: 'Create a support ticket' },
            { name: 'setup', description: 'Open the bot setup menu (admin only)' },
            { name: 'panel', description: 'Post a ticket panel with buttons (admin only)' },
            { name: 'closeticket', description: 'Close the current ticket' },
        ];
        await rest.put(Routes.applicationCommands(c.user.id), { body: commands });
        console.log('[THEPRIMES] Slash commands registered.');
    } catch (err) { console.error('[THEPRIMES] Register error:', err); }
});

// Lightweight health server (no extra deps) so the bot can run on
// free hosts that expect an HTTP port (Render, Koyeb, etc.) and so
// UptimeRobot can ping it to keep free tiers awake.
const http = require('http');
const PORT = process.env.PORT || 3000;
http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('THEPRIMES TICKET is online.');
}).listen(PORT, () => console.log(`[THEPRIMES] Health server listening on ${PORT}`));

client.login(process.env.DISCORD_TOKEN);
