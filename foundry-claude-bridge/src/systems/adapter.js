/**
 * System adapter — makes the coupled tools work across game systems by branching
 * on `game.system.id`. This exports a STRING of JavaScript (`SYS_HELPERS`) that is
 * prepended to a tool's `foundry.run` body, so the helper functions are defined
 * in the page context alongside the tool code and can read the live documents.
 *
 * Supported first-class: `pf2e`, `dnd5e`. Any other system falls through to a
 * best-effort generic branch (core fields only) so it degrades instead of failing.
 *
 * Helpers available inside a body after prepending SYS_HELPERS:
 *   __sid()                -> game.system.id ("" on failure)
 *   __strip(html)          -> plain text
 *   __hp(actorLike)        -> { value, max, temp? } | null   (shared system.attributes.hp)
 *   sysActorSummary(actor) -> { level, hp, ac }              (for list_actors)
 *   sysActorFull(actor, hideSecrets) -> { level, hp, ac, speed, abilities, saves, skills, traits, notes, biography }
 *       (biography = system-aware Background tab; hideSecrets strips .secret sections for players)
 *   sysItem(item)          -> { level, price, traits, rarity, quantity, description }
 *   sysRollOutcome(msg)    -> outcome string | null
 *
 * NOTE: keep this free of backticks and `${` so it embeds cleanly in the tool
 * template literals.
 */
export const SYS_HELPERS = `
function __sid(){ try { return (game.system && game.system.id) || ""; } catch(e){ return ""; } }
function __strip(html){ try { const d=document.createElement("div"); d.innerHTML=html||""; return (d.textContent||"").replace(/\\s+/g," ").trim(); } catch(e){ return (html||""); } }
function __secretHide(html){ try { const d=document.createElement("div"); d.innerHTML=html||""; d.querySelectorAll(".secret").forEach(function(e){ e.remove(); }); return d.innerHTML; } catch(e){ return html||""; } }
function __bioText(html, hide){ return __strip(hide ? __secretHide(html) : html); }
function __hp(o){
  const h = o && o.system && o.system.attributes && o.system.attributes.hp;
  if(!h) return null;
  const out = { value: h.value, max: h.max };
  if(h.temp!=null && h.temp!==0) out.temp = h.temp;
  return out;
}
function sysActorSummary(a){
  const s=a.system||{}, id=__sid();
  let level=null;
  if(id==="pf2e") level = (s.details&&s.details.level)?s.details.level.value:null;
  else if(id==="dnd5e") level = (s.details&&s.details.level!=null)?s.details.level:((s.details&&s.details.cr!=null)?("CR "+s.details.cr):null);
  else level = (s.details&&s.details.level!=null)?((s.details.level&&s.details.level.value!=null)?s.details.level.value:s.details.level):null;
  return { level, hp: __hp(a), ac: (s.attributes&&s.attributes.ac)?s.attributes.ac.value:null };
}
function sysActorFull(a, hideSecrets){
  const s=a.system||{}, id=__sid();
  const abilities={}, saves={}, skills={};
  let level=null, speed=null, traits=null, notes=null, bio=null;
  if(id==="pf2e"){
    level = (s.details&&s.details.level)?s.details.level.value:null;
    speed = (s.attributes&&s.attributes.speed)?s.attributes.speed.value:null;
    for(const [k,v] of Object.entries(s.abilities||{})) abilities[k]= v ? (v.mod!=null?v.mod:(v.value!=null?v.value:null)) : null;
    for(const [k,v] of Object.entries(s.saves||{})) saves[k]= v ? (v.value!=null?v.value:(v.mod!=null?v.mod:null)) : null;
    for(const [k,v] of Object.entries(s.skills||{})) skills[k]= v ? (v.value!=null?v.value:(v.mod!=null?v.mod:null)) : null;
    traits = (s.traits&&s.traits.value)?s.traits.value:[];
    notes = (s.details&&s.details.publicNotes) || (s.details&&s.details.biography&&s.details.biography.value) || null;
    { const b=(s.details&&s.details.biography)||{}; bio={ appearance:__bioText(b.appearance,hideSecrets), backstory:__bioText(b.backstory,hideSecrets), birthPlace:__bioText(b.birthPlace,hideSecrets), attitude:__bioText(b.attitude,hideSecrets), edicts:(Array.isArray(b.edicts)?b.edicts:[]), anathema:(Array.isArray(b.anathema)?b.anathema:[]), likes:__bioText(b.likes,hideSecrets), dislikes:__bioText(b.dislikes,hideSecrets), catchphrases:__bioText(b.catchphrases,hideSecrets), allies:__bioText(b.allies,hideSecrets), enemies:__bioText(b.enemies,hideSecrets), organizations:__bioText(b.organizations,hideSecrets), campaignNotes:__bioText(b.campaignNotes,hideSecrets) }; }
  } else if(id==="dnd5e"){
    level = (s.details&&s.details.level!=null)?s.details.level:((s.details&&s.details.cr!=null)?("CR "+s.details.cr):null);
    speed = (s.attributes&&s.attributes.movement)?s.attributes.movement.walk:null;
    for(const [k,v] of Object.entries(s.abilities||{})){ if(v){ abilities[k]= v.mod!=null?v.mod:null; saves[k]= v.save!=null?v.save:null; } }
    for(const [k,v] of Object.entries(s.skills||{})) skills[k]= v ? (v.total!=null?v.total:(v.mod!=null?v.mod:null)) : null;
    const t = (s.details&&s.details.type)?(s.details.type.value||s.details.type):null;
    traits = { type: t, size: s.traits?s.traits.size:null };
    notes = (s.details&&s.details.biography&&(s.details.biography.value||s.details.biography.public)) || null;
    { const b=(s.details&&s.details.biography)||{}, d=(s.details||{}); bio={ biography:__bioText(b.value,hideSecrets), publicBiography:__bioText(b.public,hideSecrets), appearance:__bioText(d.appearance,hideSecrets), personalityTraits:__bioText(d.trait,hideSecrets), ideals:__bioText(d.ideal,hideSecrets), bonds:__bioText(d.bond,hideSecrets), flaws:__bioText(d.flaw,hideSecrets) }; }
  } else {
    for(const [k,v] of Object.entries(s.abilities||{})) abilities[k]= (v&&typeof v==="object") ? (v.mod!=null?v.mod:(v.value!=null?v.value:null)) : (v!=null?v:null);
    traits = (s.traits&&s.traits.value)?s.traits.value:[];
    notes = (s.details&&s.details.biography&&s.details.biography.value) || null;
  }
  return { level, hp: __hp(a), ac: (s.attributes&&s.attributes.ac)?s.attributes.ac.value:null, speed, abilities, saves, skills, traits, notes, biography: bio };
}
function sysItem(i){
  const s=i.system||{}, id=__sid();
  const out = { level:null, price:null, traits:null, rarity:null, quantity:(s.quantity!=null?s.quantity:null), description: __strip(s.description&&s.description.value) };
  if(id==="pf2e"){
    out.level = s.level?s.level.value:null;
    out.price = s.price?s.price.value:null;
    out.traits = s.traits?s.traits.value:null;
    out.rarity = s.traits?s.traits.rarity:null;
  } else if(id==="dnd5e"){
    out.level = (i.type==="spell"&&s.level!=null)?s.level:null;
    out.price = s.price!=null?s.price:null;
    out.traits = s.properties?Array.from(s.properties):null;
    out.rarity = s.rarity!=null?s.rarity:null;
  } else {
    out.level = s.level?(s.level.value!=null?s.level.value:s.level):null;
    out.rarity = (s.traits&&s.traits.rarity)||(s.rarity!=null?s.rarity:null)||null;
  }
  return out;
}
function sysRollOutcome(m){
  const id=__sid();
  if(id==="pf2e") return (m.flags&&m.flags.pf2e&&m.flags.pf2e.context&&m.flags.pf2e.context.outcome) || null;
  if(id==="dnd5e"){
    try{
      for(const r of (m.rolls||[])){
        const terms = r.dice || r.terms || [];
        for(const d of terms){
          if(d && d.faces===20 && Array.isArray(d.results)){
            for(const res of d.results){ if(res && res.active!==false){ if(res.result===20) return "critical"; if(res.result===1) return "fumble"; } }
          }
        }
      }
    }catch(e){}
    return null;
  }
  return null;
}
`;
