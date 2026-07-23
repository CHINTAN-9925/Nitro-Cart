import { MAPS, MAP_IDS, type PlayerProfile } from '@nitro-clash/shared';
import { api, ApiHttpError } from '../../net/ApiClient';
import { createParty, fetchParty, partyWsUrl } from '../../net/PartyClient';
import { resolveWsUrl } from '../../net/endpoints';
import { BTN_CSS, GHOST_BTN_CSS, RARITY_COLORS, button, clear, el } from './dom';
import { renderMapPreview } from './MapPreview';

export interface EnterMatchOptions {
  wsUrl: string;
  /** Backend identity, when the player is authenticated. Omitted for anonymous
   *  autoplay / offline (the game-server treats the connection as anonymous). */
  identity?: { accountId: string; displayName: string };
  /** Arena hint for the client (offline fallback). Online the server announces
   *  its map in the join handshake, which always wins. */
  map?: string;
  /** Private-match code, when entering via a party — shown in-game to share. */
  partyCode?: string;
}

/** localStorage key for the last-picked arena (survives reloads). */
const MAP_PREF_KEY = 'nitro.map';
/** localStorage key for the host's preferred party match length. */
const DURATION_PREF_KEY = 'nitro.partyDuration';

/** Host-pickable party match lengths (seconds) — mirrors the server's clamp. */
const PARTY_DURATIONS = [120, 180, 300, 600] as const;

function preferredMap(): string {
  const stored = localStorage.getItem(MAP_PREF_KEY);
  return stored && MAP_IDS.includes(stored) ? stored : MAP_IDS[0];
}

function preferredDuration(): number {
  const stored = Number(localStorage.getItem(DURATION_PREF_KEY));
  return (PARTY_DURATIONS as readonly number[]).includes(stored) ? stored : 180;
}

function fmtDuration(s: number): string {
  return s % 60 === 0 ? `${s / 60} min` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The front-end shell: an auth gate (Play as Guest), a main menu with the
 * garage / shop / leaderboard / daily-challenge panels, and the matchmaking
 * queue that hands off to the game. Everything reads from the authoritative API
 * via ApiClient; the menu only renders and issues intents.
 */
export class MainMenu {
  readonly root: HTMLElement;
  private content: HTMLElement;
  private header: HTMLElement;
  private profile: PlayerProfile | null = null;
  private queuePoll: number | null = null;
  private selectedMap = preferredMap();
  private partyDuration = preferredDuration();

  constructor(private onEnterMatch: (opts: EnterMatchOptions) => void) {
    injectMenuStyles();
    this.root = el(
      'div',
      'position:fixed;inset:0;z-index:100;display:flex;flex-direction:column;color:#fff;' +
        'font-family:system-ui,sans-serif;background:radial-gradient(circle at 50% 20%,#232a3a,#0c0e14);',
    );
    this.header = el('div', 'flex:0 0 auto;');
    this.content = el(
      'div',
      // `safe center` + overflow-y: tall panels (map picker + party controls)
      // scroll instead of clipping off-screen on short viewports.
      'flex:1 1 auto;display:flex;flex-direction:column;align-items:center;justify-content:safe center;' +
        'gap:16px;padding:24px;overflow-y:auto;',
    );
    this.root.append(this.header, this.content);
  }

  mount(parent: HTMLElement = document.body): void {
    parent.append(this.root);
    void this.boot();
  }

  show(): void {
    this.root.style.display = 'flex';
    void this.refreshProfile().then(() => this.showMain());
  }
  hide(): void {
    this.stopQueuePoll();
    this.root.style.display = 'none';
  }

  private async boot(): Promise<void> {
    if (api.isLoggedIn) {
      try {
        this.profile = await api.me();
        this.showMain();
        return;
      } catch {
        api.logout(); // stale/expired — fall back to the gate
      }
    }
    this.showAuthGate();
  }

  private async refreshProfile(): Promise<void> {
    try {
      this.profile = await api.me();
    } catch {
      /* leave stale */
    }
    this.renderHeader();
  }

  // ---- Auth gate ----

  private showAuthGate(): void {
    clear(this.header);
    clear(this.content);
    const card = el(
      'div',
      'display:flex;flex-direction:column;align-items:center;gap:14px;padding:44px 56px;border-radius:20px;' +
        'background:rgba(0,0,0,0.35);border:1px solid rgba(255,255,255,0.08);' +
        'box-shadow:0 20px 60px rgba(0,0,0,0.45);animation:nitroFadeUp .3s ease;',
    );
    const title = el(
      'div',
      'font-size:62px;font-weight:900;letter-spacing:4px;text-align:center;line-height:1;' +
        'text-shadow:0 0 34px rgba(255,204,68,0.35);',
      'NITRO CLASH',
    );
    const tagline = el(
      'div',
      'font-size:14px;letter-spacing:5px;opacity:0.65;text-align:center;margin-bottom:12px;text-transform:uppercase;',
      'Arena kart combat',
    );

    const playGuest = button('Play as Guest', () => void this.doGuest(), 'font-size:18px;padding:16px 46px;');
    const status = el('div', 'font-size:13px;opacity:0.7;height:18px;');

    // Optional email login (secondary).
    const email = inputField('Email');
    const pass = inputField('Password', 'password');
    const loginBtn = button(
      'Log in',
      () => void this.doLogin(email.value, pass.value, status),
      GHOST_BTN_CSS,
    );
    loginBtn.style.cssText = GHOST_BTN_CSS;
    const registerBtn = button(
      'Register',
      () => void this.doRegister(email.value, pass.value, status),
      GHOST_BTN_CSS,
    );
    registerBtn.style.cssText = GHOST_BTN_CSS;
    const emailRow = el('div', 'display:flex;flex-direction:column;gap:8px;width:280px;margin-top:8px;');
    const btnRow = el('div', 'display:flex;gap:8px;justify-content:center;');
    btnRow.append(loginBtn, registerBtn);
    emailRow.append(email, pass, btnRow);

    card.append(title, tagline, playGuest, status, emailRow);
    this.content.append(card);
  }

  private async doGuest(): Promise<void> {
    await api.guest();
    await this.afterLogin();
  }
  private async doLogin(email: string, password: string, status: HTMLElement): Promise<void> {
    try {
      await api.login(email, password);
      await this.afterLogin();
    } catch (e) {
      status.textContent = e instanceof ApiHttpError ? e.message : 'Login failed';
    }
  }
  private async doRegister(email: string, password: string, status: HTMLElement): Promise<void> {
    try {
      await api.register(email, password);
      await this.afterLogin();
    } catch (e) {
      status.textContent = e instanceof ApiHttpError ? e.message : 'Registration failed';
    }
  }
  private async afterLogin(): Promise<void> {
    this.profile = await api.me();
    this.showMain();
  }

  // ---- Main menu ----

  private renderHeader(): void {
    clear(this.header);
    if (!this.profile) return;
    const p = this.profile;
    const bar = el(
      'div',
      'display:flex;align-items:center;gap:16px;padding:14px 22px;background:rgba(0,0,0,0.35);',
    );
    const name = el('div', 'font-size:18px;font-weight:800;', p.displayName);
    const lvl = el('div', 'font-size:13px;opacity:0.8;', `Level ${p.level}`);
    const xpWrap = el('div', 'flex:1;max-width:280px;height:8px;background:rgba(255,255,255,0.12);border-radius:6px;overflow:hidden;');
    const xpFill = el('div', `height:100%;width:${Math.min(100, (p.xp / p.xpToNext) * 100)}%;background:#ffcc44;`);
    xpWrap.append(xpFill);
    const xpText = el('div', 'font-size:12px;opacity:0.7;', `${p.xp} / ${p.xpToNext} XP`);
    const bolts = el('div', 'font-size:14px;font-weight:700;color:#ffcc44;', `⚡ ${p.currencySoft}`);
    const coins = el('div', 'font-size:14px;font-weight:700;color:#7fd0ff;', `◈ ${p.currencyPremium}`);
    const spacer = el('div', 'flex:1;');
    const logout = button('Log out', () => this.doLogout(), GHOST_BTN_CSS + 'padding:6px 12px;font-size:12px;');
    bar.append(name, lvl, xpWrap, xpText, spacer, bolts, coins, logout);
    this.header.append(bar);
  }

  private doLogout(): void {
    api.logout();
    this.profile = null;
    this.showAuthGate();
  }

  private showMain(): void {
    this.stopQueuePoll();
    this.renderHeader();
    clear(this.content);

    const nav = el('div', 'display:flex;gap:8px;flex-wrap:wrap;justify-content:center;');
    const panel = el(
      'div',
      'width:min(980px,94vw);min-height:320px;background:rgba(0,0,0,0.3);border-radius:16px;' +
        'border:1px solid rgba(255,255,255,0.07);padding:24px 26px;animation:nitroFadeUp .28s ease;',
    );
    const tabs: [string, () => void][] = [
      ['▶ Play', () => this.renderPlay(panel)],
      ['Garage', () => void this.renderGarage(panel)],
      ['Shop', () => void this.renderShop(panel)],
      ['Leaderboard', () => void this.renderLeaderboard(panel)],
      ['Challenges', () => void this.renderChallenges(panel)],
    ];
    const navBtns: HTMLButtonElement[] = [];
    const styleTab = (b: HTMLButtonElement, active: boolean): void => {
      b.style.cssText =
        GHOST_BTN_CSS +
        'border-radius:12px;padding:10px 20px;transition:background .15s,color .15s,border-color .15s;' +
        (active
          ? 'background:rgba(255,204,68,0.16);border:1px solid rgba(255,204,68,0.55);color:#ffcc44;font-weight:800;'
          : '');
    };
    tabs.forEach(([label, fn], i) => {
      const b = button(label, () => {
        navBtns.forEach((nb, j) => styleTab(nb, j === i));
        fn();
      });
      styleTab(b, i === 0);
      navBtns.push(b);
      nav.append(b);
    });
    this.content.append(nav, panel);
    this.renderPlay(panel); // default tab
  }

  // ---- Play / matchmaking ----

  private renderPlay(panel: HTMLElement): void {
    this.stopQueuePoll();
    clear(panel);
    panel.style.textAlign = 'left';

    const header = el('div', 'display:flex;align-items:baseline;gap:12px;justify-content:center;margin-bottom:18px;');
    header.append(
      el('div', 'font-size:26px;font-weight:900;letter-spacing:1px;', 'Free-For-All'),
      el('div', 'font-size:13px;opacity:0.55;', 'up to 8 players'),
    );

    // Two columns that fit above the fold: arena selection left, actions right.
    // flex-wrap keeps narrow windows usable (columns stack, panel scrolls).
    const cols = el('div', 'display:flex;gap:28px;flex-wrap:wrap;justify-content:center;');
    const left = el('div', 'flex:1 1 400px;min-width:320px;max-width:480px;');
    const right = el('div', 'flex:1 1 280px;min-width:280px;max-width:360px;display:flex;flex-direction:column;');
    cols.append(left, right);
    panel.append(header, cols);

    // ---- Left: arena picker (live preview + thumbnail strip) ----
    left.append(sectionLabel('CHOOSE ARENA'));

    const previewWrap = el(
      'div',
      'position:relative;border-radius:14px;overflow:hidden;border:1px solid rgba(255,255,255,0.12);' +
        'width:fit-content;margin:0 auto;box-shadow:0 12px 34px rgba(0,0,0,0.35);',
    );
    const bigCanvas = document.createElement('canvas');
    bigCanvas.style.display = 'block';
    const nameBar = el(
      'div',
      'position:absolute;left:0;right:0;bottom:0;display:flex;align-items:center;gap:6px;padding:26px 12px 10px;' +
        'background:linear-gradient(transparent,rgba(0,0,0,0.72));',
    );
    const bigName = el('div', 'font-size:17px;font-weight:800;flex:1;text-shadow:0 1px 6px rgba(0,0,0,0.8);');
    const chipsBox = el('div', 'display:flex;gap:4px;');
    nameBar.append(bigName, chipsBox);
    previewWrap.append(bigCanvas, nameBar);

    const desc = el('div', 'font-size:12.5px;opacity:0.7;margin:10px 4px 12px;text-align:center;min-height:32px;');
    const thumbs = el('div', 'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;');
    left.append(previewWrap, desc, thumbs);

    // ---- Right: quick match + private party ----
    right.append(sectionLabel('QUICK MATCH'));
    const findBtn = button('Find Match', () => void this.startQueue(panel), 'width:100%;font-size:17px;padding:15px 20px;');
    right.append(
      findBtn,
      el('div', 'font-size:11.5px;opacity:0.5;margin:8px 2px 0;', 'Public matchmaking — jump into the next open lobby.'),
      el('div', 'height:1px;background:rgba(255,255,255,0.1);margin:16px 0 14px;'),
      sectionLabel('PRIVATE PARTY'),
    );

    const status = el('div', 'font-size:12px;color:#ff9a8a;min-height:16px;margin-top:8px;');

    // Host setting: match length for the party you create.
    const durRow = el('div', 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:10px;');
    durRow.append(el('div', 'font-size:12px;opacity:0.6;margin-right:2px;', 'Match length'));
    const chips = new Map<number, HTMLButtonElement>();
    const styleChip = (b: HTMLButtonElement, on: boolean): void => {
      b.style.cssText =
        'pointer-events:auto;cursor:pointer;padding:5px 12px;border-radius:16px;font-size:12px;font-weight:700;' +
        'transition:background .12s,color .12s;' +
        (on
          ? 'background:#ffcc44;color:#181818;border:1px solid #ffcc44;'
          : 'background:rgba(255,255,255,0.06);color:#ddd;border:1px solid rgba(255,255,255,0.18);');
    };
    for (const d of PARTY_DURATIONS) {
      const chip = el('button', '', fmtDuration(d));
      styleChip(chip, d === this.partyDuration);
      chip.onclick = () => {
        this.partyDuration = d;
        localStorage.setItem(DURATION_PREF_KEY, String(d));
        for (const [dd, b] of chips) styleChip(b, dd === d);
      };
      chips.set(d, chip);
      durRow.append(chip);
    }

    const createBtn = button(
      'Create Party',
      () => void this.doCreateParty(panel, status),
      GHOST_BTN_CSS + 'width:100%;font-weight:800;padding:13px 20px;border-color:rgba(63,240,200,0.4);color:#9fe8d8;',
    );
    const orLine = el('div', 'font-size:11px;opacity:0.45;text-align:center;margin:10px 0 8px;letter-spacing:1px;', '— or join with a code —');

    const joinRow = el('div', 'display:flex;gap:8px;');
    const codeInput = el('input');
    codeInput.placeholder = 'PARTY CODE';
    codeInput.maxLength = 5;
    codeInput.style.cssText =
      'pointer-events:auto;flex:1;min-width:0;padding:10px 12px;border-radius:10px;text-align:center;' +
      'border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.06);color:#fff;' +
      'font-size:16px;font-weight:800;letter-spacing:4px;text-transform:uppercase;';
    codeInput.oninput = () => (codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    codeInput.onkeydown = (e) => {
      if (e.key === 'Enter') void this.doJoinParty(codeInput.value, status);
    };
    const joinBtn = button('Join', () => void this.doJoinParty(codeInput.value, status), BTN_CSS + 'padding:10px 24px;');
    joinRow.append(codeInput, joinBtn);
    right.append(durRow, createBtn, orLine, joinRow, status);

    // ---- Selection wiring ----
    const thumbEls = new Map<string, { card: HTMLElement; setSelected: (on: boolean) => void }>();
    const select = (id: string): void => {
      this.selectedMap = id;
      localStorage.setItem(MAP_PREF_KEY, id);
      const map = MAPS[id];
      renderMapPreview(map, bigCanvas, 300);
      bigName.textContent = map.name;
      clear(chipsBox);
      const kinds = new Set((map.hazards ?? []).map((h) => h.kind));
      if (kinds.has('dot')) chipsBox.append(hazardChip('🔥 burn', '#ff7722'));
      if (kinds.has('kill')) chipsBox.append(hazardChip('☠ instant', '#2299ff'));
      if (kinds.size === 0) chipsBox.append(hazardChip('✓ safe', '#66d17a'));
      desc.textContent = map.description ?? '';
      findBtn.textContent = `Find Match · ${map.name}`;
      for (const [mid, t] of thumbEls) t.setSelected(mid === id);
    };
    for (const id of MAP_IDS) {
      const t = buildMapThumb(id, () => select(id));
      thumbEls.set(id, t);
      thumbs.append(t.card);
    }
    select(this.selectedMap);
  }

  private async doCreateParty(panel: HTMLElement, status: HTMLElement): Promise<void> {
    status.textContent = '';
    try {
      const { code, mapId, durationS } = await createParty(this.selectedMap, this.partyDuration);
      this.renderPartyLobby(panel, code, mapId, durationS ?? this.partyDuration);
    } catch {
      status.textContent = 'Could not create a party — is the game server running?';
    }
  }

  private async doJoinParty(rawCode: string, status: HTMLElement): Promise<void> {
    const code = rawCode.trim().toUpperCase();
    if (code.length < 4) {
      status.textContent = 'Enter the 5-character party code.';
      return;
    }
    status.textContent = '';
    try {
      const info = await fetchParty(code);
      if (!info) {
        status.textContent = `No party found for code ${code} — it may have expired.`;
        return;
      }
      this.enterMatch(partyWsUrl(info.code), { map: info.mapId, partyCode: info.code });
    } catch {
      status.textContent = 'Could not reach the game server.';
    }
  }

  /** Post-create screen: the shareable code, big and copyable. */
  private renderPartyLobby(panel: HTMLElement, code: string, mapId: string, durationS?: number): void {
    clear(panel);
    panel.style.textAlign = 'center';
    const map = MAPS[mapId];

    panel.append(el('div', 'font-size:14px;opacity:0.7;margin-top:18px;', 'Party created — share this code:'));

    const codeBox = el(
      'div',
      'pointer-events:auto;cursor:pointer;display:inline-block;margin:14px auto;padding:14px 30px;' +
        'font-size:44px;font-weight:900;letter-spacing:14px;text-indent:14px;border-radius:14px;' +
        'background:rgba(255,255,255,0.08);border:2px dashed rgba(255,255,255,0.25);user-select:all;',
      code,
    );
    const hint = el('div', 'font-size:12px;opacity:0.6;', 'click to copy');
    codeBox.onclick = () => {
      void navigator.clipboard?.writeText(code).catch(() => {});
      hint.textContent = 'copied!';
      setTimeout(() => (hint.textContent = 'click to copy'), 1500);
    };

    const previewBox = el(
      'div',
      'width:fit-content;margin:6px auto 0;border-radius:10px;overflow:hidden;border:1px solid rgba(255,255,255,0.14);',
    );
    if (map) {
      const mini = document.createElement('canvas');
      mini.style.display = 'block';
      renderMapPreview(map, mini, 120);
      previewBox.append(mini);
    }
    const mapLine = el(
      'div',
      'font-size:14px;opacity:0.8;margin:10px 0 4px;',
      `Arena: ${map?.name ?? mapId}${durationS ? ` · ${fmtDuration(durationS)} match` : ''}`,
    );
    const note = el(
      'div',
      'font-size:12px;opacity:0.55;max-width:420px;margin:0 auto 20px;',
      'Friends can join from the menu with this code — even after the match starts.',
    );

    const enterBtn = button(
      'Enter Arena',
      () => this.enterMatch(partyWsUrl(code), { map: mapId, partyCode: code }),
      'font-size:18px;padding:16px 44px;',
    );
    const backBtn = button('Cancel', () => this.renderPlay(panel), GHOST_BTN_CSS + 'margin-left:10px;');

    const btnRow = el('div', 'margin-top:6px;');
    btnRow.append(enterBtn, backBtn);
    panel.append(codeBox, hint, previewBox, mapLine, note, btnRow);
  }

  private async startQueue(panel: HTMLElement): Promise<void> {
    clear(panel);
    const spinner = el('div', 'font-size:22px;font-weight:800;', 'Finding Match…');
    const info = el('div', 'font-size:14px;opacity:0.75;margin:8px 0 16px;', 'Entering queue…');
    const cancel = button('Cancel', () => void this.cancelQueue(panel), GHOST_BTN_CSS);
    panel.append(spinner, info, cancel);

    try {
      await api.queue();
    } catch (e) {
      info.textContent = e instanceof ApiHttpError ? e.message : 'Failed to queue';
      return;
    }
    this.queuePoll = window.setInterval(async () => {
      try {
        const st = await api.matchmakingStatus();
        if (st.state === 'matched') {
          this.stopQueuePoll();
          this.enterMatch(resolveWsUrl(st.serverUrl));
        } else if (st.state === 'queued') {
          info.textContent = `${st.playersInQueue} in queue · ~${st.etaSeconds}s`;
        } else {
          info.textContent = 'Not in queue';
        }
      } catch {
        /* transient */
      }
    }, 1000);
  }

  private async cancelQueue(panel: HTMLElement): Promise<void> {
    this.stopQueuePoll();
    try {
      await api.cancelQueue();
    } catch {
      /* ignore */
    }
    this.renderPlay(panel);
  }

  private stopQueuePoll(): void {
    if (this.queuePoll !== null) {
      clearInterval(this.queuePoll);
      this.queuePoll = null;
    }
  }

  private enterMatch(wsUrl: string, opts: { map?: string; partyCode?: string } = {}): void {
    if (!this.profile) return;
    this.hide();
    this.onEnterMatch({
      wsUrl,
      identity: { accountId: this.profile.id, displayName: this.profile.displayName },
      map: opts.map ?? this.selectedMap,
      partyCode: opts.partyCode,
    });
  }

  // ---- Garage ----

  private async renderGarage(panel: HTMLElement): Promise<void> {
    this.stopQueuePoll();
    clear(panel);
    panel.style.textAlign = 'left';
    panel.append(el('div', 'font-size:22px;font-weight:800;margin-bottom:12px;', 'Garage'));
    const list = el('div', 'display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto;');
    panel.append(list);

    const [inv, { loadout }] = await Promise.all([api.inventory(), api.loadout()]);
    for (const item of inv.items) {
      const row = el(
        'div',
        'display:grid;grid-template-columns:1fr auto auto;gap:10px;align-items:center;padding:8px 12px;' +
          'border-radius:8px;background:rgba(255,255,255,0.05);',
      );
      const equipped = loadout[item.category] === item.id;
      const label = el('div', `color:${RARITY_COLORS[item.rarity] ?? '#eee'};font-weight:600;`);
      label.textContent = `${item.name}  ·  ${item.category}`;
      const state = el('div', 'font-size:12px;opacity:0.7;', item.owned ? (equipped ? 'Equipped' : 'Owned') : lockText(item));
      const act = item.owned && !equipped ? button('Equip', () => void this.equip(item.category, item.id, panel), GHOST_BTN_CSS + 'padding:6px 12px;') : el('div');
      row.append(label, state, act);
      list.append(row);
    }
  }

  private async equip(slot: string, itemId: string, panel: HTMLElement): Promise<void> {
    try {
      await api.equip(slot, itemId);
    } catch {
      /* ignore */
    }
    await this.renderGarage(panel);
  }

  // ---- Shop ----

  private async renderShop(panel: HTMLElement): Promise<void> {
    this.stopQueuePoll();
    clear(panel);
    panel.style.textAlign = 'left';
    panel.append(el('div', 'font-size:22px;font-weight:800;margin-bottom:12px;', 'Shop'));
    const grid = el('div', 'display:grid;grid-template-columns:repeat(2,1fr);gap:10px;');
    panel.append(grid);

    const shop = await api.shop();
    for (const item of shop.items) {
      const card = el('div', 'padding:12px;border-radius:10px;background:rgba(255,255,255,0.05);');
      card.append(el('div', `font-weight:700;color:${RARITY_COLORS[item.rarity] ?? '#eee'};`, item.name));
      card.append(el('div', 'font-size:12px;opacity:0.7;margin-bottom:8px;', item.category));
      if (item.owned) {
        card.append(el('div', 'font-size:13px;opacity:0.7;', 'Owned'));
      } else if (item.priceSoft !== null) {
        card.append(button(`⚡ ${item.priceSoft}`, () => void this.buy(item.id, 'soft', panel), BTN_CSS + 'padding:6px 14px;'));
      } else if (item.pricePremium !== null) {
        card.append(button(`◈ ${item.pricePremium}`, () => void this.buy(item.id, 'premium', panel), BTN_CSS + 'padding:6px 14px;background:#7fd0ff;'));
      }
      grid.append(card);
    }
  }

  private async buy(itemId: string, currency: 'soft' | 'premium', panel: HTMLElement): Promise<void> {
    try {
      await api.purchase(itemId, currency);
      await this.refreshProfile();
    } catch {
      /* ignore (insufficient funds, etc.) */
    }
    await this.renderShop(panel);
  }

  // ---- Leaderboard ----

  private async renderLeaderboard(panel: HTMLElement): Promise<void> {
    this.stopQueuePoll();
    clear(panel);
    panel.style.textAlign = 'left';
    panel.append(el('div', 'font-size:22px;font-weight:800;margin-bottom:12px;', 'Leaderboard · Kills'));
    const list = el('div', 'display:flex;flex-direction:column;gap:4px;max-height:420px;overflow-y:auto;');
    panel.append(list);
    const lb = await api.leaderboard('kills');
    if (lb.entries.length === 0) list.append(el('div', 'opacity:0.6;', 'No ranked players yet.'));
    for (const e of lb.entries) {
      const mine = e.playerId === api.playerId;
      const row = el(
        'div',
        'display:grid;grid-template-columns:40px 1fr 70px;gap:8px;padding:6px 12px;border-radius:6px;' +
          (mine ? 'background:rgba(255,204,68,0.16);color:#ffcc44;font-weight:700;' : 'background:rgba(255,255,255,0.04);'),
      );
      row.append(el('div', '', `#${e.rank}`), el('div', '', e.displayName), el('div', 'text-align:right;', `${e.score}`));
      list.append(row);
    }
  }

  // ---- Daily challenges ----

  private async renderChallenges(panel: HTMLElement): Promise<void> {
    this.stopQueuePoll();
    clear(panel);
    panel.style.textAlign = 'left';
    panel.append(el('div', 'font-size:22px;font-weight:800;margin-bottom:12px;', 'Daily Challenges'));
    const list = el('div', 'display:flex;flex-direction:column;gap:10px;');
    panel.append(list);
    const { challenges } = await api.challenges();
    for (const c of challenges) {
      const card = el('div', 'padding:12px;border-radius:10px;background:rgba(255,255,255,0.05);');
      const top = el('div', 'display:flex;justify-content:space-between;');
      top.append(el('div', 'font-weight:600;', c.description), el('div', 'font-size:12px;opacity:0.7;', c.completed ? '✔ Done' : `${c.progress}/${c.target}`));
      const barWrap = el('div', 'height:6px;background:rgba(255,255,255,0.12);border-radius:6px;margin-top:8px;overflow:hidden;');
      barWrap.append(el('div', `height:100%;width:${Math.min(100, (c.progress / c.target) * 100)}%;background:${c.completed ? '#66d17a' : '#ffcc44'};`));
      const reward = el('div', 'font-size:12px;opacity:0.7;margin-top:6px;', `Reward: ${c.rewardXp} XP · ⚡ ${c.rewardCurrency}`);
      card.append(top, barWrap, reward);
      list.append(card);
    }
  }
}

// ---- Map picker thumbnails ----

/**
 * Compact arena thumbnail for the picker strip: minimap canvas + name.
 * `setSelected` swaps the accent ring so the caller owns selection state.
 */
function buildMapThumb(
  mapId: string,
  onSelect: () => void,
): { card: HTMLElement; setSelected: (on: boolean) => void } {
  const map = MAPS[mapId];
  const accent = map.theme?.accent ?? '#ffcc44';
  const card = el(
    'div',
    'pointer-events:auto;cursor:pointer;padding:6px 6px 4px;border-radius:10px;user-select:none;' +
      'background:rgba(255,255,255,0.04);border:2px solid transparent;text-align:center;' +
      'transition:transform .12s ease,border-color .12s ease,box-shadow .12s ease,background .12s ease;',
  );
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;border-radius:6px;';
  renderMapPreview(map, canvas, 64);
  const name = el(
    'div',
    'font-weight:700;font-size:10px;margin-top:4px;max-width:68px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
    map.name,
  );
  card.append(canvas, name);
  card.title = map.name;
  card.onclick = onSelect;
  card.onmouseenter = () => (card.style.transform = 'translateY(-2px)');
  card.onmouseleave = () => (card.style.transform = 'none');
  const setSelected = (on: boolean): void => {
    card.style.borderColor = on ? accent : 'transparent';
    card.style.boxShadow = on ? `0 0 14px ${accent}44` : 'none';
    card.style.background = on ? 'rgba(255,255,255,0.1)' : 'rgba(255,255,255,0.04)';
  };
  return { card, setSelected };
}

function hazardChip(label: string, color: string): HTMLElement {
  return el(
    'div',
    `font-size:10px;font-weight:700;padding:2px 7px;border-radius:20px;color:${color};` +
      `background:${color}cc;color:#fff;border:1px solid ${color};text-shadow:0 1px 2px rgba(0,0,0,0.6);`,
    label,
  );
}

/** One-time keyframes for menu entrance animations (inline styles can't hold
 *  @keyframes; everything else in the menu stays inline-styled). */
function injectMenuStyles(): void {
  if (document.getElementById('nitro-menu-css')) return;
  const style = document.createElement('style');
  style.id = 'nitro-menu-css';
  style.textContent =
    '@keyframes nitroFadeUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}' +
    '@keyframes nitroPulse{0%,100%{opacity:0.85}50%{opacity:1}}';
  document.head.append(style);
}

function sectionLabel(text: string): HTMLElement {
  return el('div', 'font-size:11px;font-weight:800;letter-spacing:2.5px;opacity:0.55;margin-bottom:8px;', text);
}

function inputField(placeholder: string, type = 'text'): HTMLInputElement {
  const input = el('input');
  input.type = type;
  input.placeholder = placeholder;
  input.style.cssText =
    'pointer-events:auto;padding:10px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);' +
    'background:rgba(255,255,255,0.06);color:#fff;font-size:14px;';
  return input;
}

function lockText(item: { unlockLevel: number | null; priceSoft: number | null; pricePremium: number | null }): string {
  if (item.unlockLevel !== null) return `Unlock at Lv.${item.unlockLevel}`;
  if (item.priceSoft !== null) return `⚡ ${item.priceSoft}`;
  if (item.pricePremium !== null) return `◈ ${item.pricePremium}`;
  return 'Locked';
}
