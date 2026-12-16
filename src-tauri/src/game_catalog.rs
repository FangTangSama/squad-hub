//! Local manifest parsing and foreground matching. No game files are opened.
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs::{self, File}, io::Read, path::{Component, Path, PathBuf}};
use std::os::windows::fs::MetadataExt;

const MAX_DOC: usize = 2 * 1024 * 1024;
const MAX_RULES: usize = 512;
const MAX_ROOTS: usize = 24;
const MAX_ENTRIES: usize = 2048;
const MAX_MANIFESTS: usize = 2048;
const REPARSE: u32 = 0x400;

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Rule { root: String, names: Vec<String> }
#[derive(Default)]
pub struct Scan {
    pub rules: Vec<Rule>,
    pub steam: usize,
    pub epic: usize,
    pub skipped: usize,
}

fn clean_path(path: &Path) -> bool {
    matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
        && path.is_absolute() && path.components().all(|p| !matches!(p,Component::ParentDir|Component::CurDir))
}
fn local_drive(path: &Path) -> bool {
    if !clean_path(path) {return false;}
    let Some(Component::Prefix(p))=path.components().next() else{return false};
    let root=format!("{}\\",p.as_os_str().to_string_lossy());
    let utf:Vec<_>=root.encode_utf16().chain(Some(0)).collect();
    let kind=unsafe {windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(utf.as_ptr())};
    matches!(kind,2|3) // removable or fixed, never a mapped share
}
fn real_dir(path: &Path) -> bool {
    if !local_drive(path) { return false; }
    // Check parents first so a junction/reparse point is never traversed.
    let parents: Vec<_> = path.ancestors().filter(|p| p.has_root()).collect();
    parents.into_iter().rev().all(|p| {
        fs::symlink_metadata(p).is_ok_and(|m| m.is_dir() && m.file_attributes() & REPARSE == 0)
    })
}
fn read(path:&Path)->Option<String>{
    let m=fs::symlink_metadata(path).ok()?;
    if !m.is_file() || m.file_attributes()&REPARSE!=0 || m.len()>MAX_DOC as u64{return None;}
    let mut bytes=Vec::new();
    File::open(path).ok()?.take(MAX_DOC as u64+1).read_to_end(&mut bytes).ok()?;
    if bytes.len()>MAX_DOC{return None;}
    let text=String::from_utf8(bytes).ok()?;
    Some(text.trim_start_matches('\u{feff}').to_owned())
}

enum Kv{ Text(String), Map(BTreeMap<String,Kv>) }
impl Kv {
 fn get(&self,key:&str)->Option<&Self>{if let Self::Map(map)=self{map.get(&key.to_ascii_lowercase())}else{None}}
 fn text(&self)->Option<&str>{if let Self::Text(s)=self{Some(s)}else{None}}
}
struct Vdf<'a>{ b:&'a [u8], at:usize }
impl Vdf<'_>{
 fn space(&mut self){
   loop{
     while self.b.get(self.at).is_some_and(|c|c.is_ascii_whitespace()){self.at+=1}
     if self.b.get(self.at..self.at+2)==Some(b"//"){
       while self.b.get(self.at).is_some_and(|c|*c!=b'\n'){self.at+=1}
     }else{break;}
   }
 }
 fn atom(&mut self)->Option<String>{
   self.space();
   let quoted=*self.b.get(self.at)?==b'"';
   if quoted{self.at+=1;}
   let mut out=Vec::new();
   while let Some(&c)=self.b.get(self.at){
     if quoted && c==b'"'{self.at+=1;return String::from_utf8(out).ok();}
     if !quoted && (c.is_ascii_whitespace() || matches!(c,b'{'|b'}'|b'"')){break;}
     self.at+=1;
     if quoted && c==b'\\' && self.b.get(self.at).is_some_and(|e|matches!(*e,b'\\'|b'"')){
       out.push(self.b[self.at]);self.at+=1;
     }else{out.push(c);}
   }
   if quoted || out.is_empty(){None}else{String::from_utf8(out).ok()}
 }
 fn map(&mut self, depth:u8)->Option<Kv>{
   if depth>12{return None}
   let mut map=BTreeMap::new();
   loop{
     self.space();
     match self.b.get(self.at){
       None if depth==0=>return Some(Kv::Map(map)),
       Some(b'}') if depth>0=>{self.at+=1;return Some(Kv::Map(map));}
       None|Some(b'}')=>return None,
       _=>{}
     }
     let key=self.atom()?.to_ascii_lowercase();
     self.space();
     let value=if self.b.get(self.at)==Some(&b'{'){self.at+=1;self.map(depth+1)?}else{Kv::Text(self.atom()?)};
     map.insert(key,value);
   }
 }
}
fn kv(text:&str)->Option<Kv>{Vdf{b:text.as_bytes(),at:0}.map(0)}

fn display_guess(s:&str)->Option<String>{
 let n:String=s.chars().filter(|c|c.is_ascii_alphanumeric()).map(|c|c.to_ascii_lowercase()).collect();
 (n.len()>=4 && n.len()<=100).then_some(n)
}
fn base(s:&str)->&str{s.rsplit(['\\','/']).next().unwrap_or_default()}
fn helper(name:&str)->bool{
 let n=name.to_ascii_lowercase();
 ["launcher","updater","uninstall","crashreport","crashpad","bootstrap","redistributable","prereq",
  "cefhelper","helper","easyanticheat","battleye"].iter().any(|p|n.contains(p)) ||
 ["steam.exe","epicgameslauncher.exe","battle.net.exe","agent.exe","riotclientservices.exe","leagueclient.exe",
  "leagueclientux.exe","leagueclientuxrender.exe","vgc.exe","vgm.exe","valorant.exe","losslessscaling.exe",
  "wallpaper32.exe","wallpaper64.exe","wallpaperui.exe","setup.exe","install.exe"].contains(&n.as_str())
}

fn descriptor(root:&Path,names:Vec<String>)->Option<Rule>{
 if !local_drive(root) || names.is_empty(){return None;}
 let root=root.to_str()?.replace('/',"\\").trim_end_matches('\\').to_ascii_lowercase();
 Some(Rule{root,names})
}
fn steam_rule(doc:&str, root:&Path, id:&str)->Option<Rule>{
 let app=kv(doc)?;
 let app=app.get("AppState")?;
 if app.get("appid")?.text()!=Some(id) {return None;}
 let f=app.get("installdir")?.text()?;
 if f.is_empty() || f=="." || f==".." || f.contains(['\\','/',':']) {return None;}
 let flags:u64=app.get("StateFlags")?.text()?.parse().ok()?;
 if flags&4==0{return None;}
 let name=app.get("name").and_then(Kv::text).unwrap_or(f);
 let names=match id {
   "730"=>vec!["cs2.exe".into()],
   "570"=>vec!["dota2.exe".into()],
   "2357570"=>vec!["overwatch.exe".into()],
   _=>[f,name].into_iter().filter_map(display_guess).collect(),
 };
 descriptor(&root.join("steamapps").join("common").join(f),names)
}
fn json_obj(text:&str)->Option<Value>{serde_json::from_str(text).ok()}
fn epic_rule(doc:&str)->Option<Rule>{
 let v=json_obj(doc)?;
 if v["bIsIncompleteInstall"].as_bool()==Some(true)||v["bIsApplication"].as_bool()==Some(false){return None;}
 let root=Path::new(v["InstallLocation"].as_str()?);
 // Epic documents the retail game binary separately from its launcher.
 if v["AppName"].as_str()==Some("Fortnite") || v["DisplayName"].as_str()==Some("Fortnite"){
     return descriptor(root,vec![r"\fortnitegame\binaries\win64\fortniteclient-win64-shipping.exe".into()]);
 }
 let launch=PathBuf::from(v["LaunchExecutable"].as_str()?.replace('/',"\\"));
 if !launch.components().all(|c| matches!(c,Component::Normal(_))) {return None;}
 let exe=launch.file_name()?.to_str()?.to_ascii_lowercase();
 if helper(&exe) || !exe.ends_with(".exe"){return None;}
 let rule=descriptor(root,vec![format!("\\{}",launch.to_str()?.to_ascii_lowercase())])?;
 Some(rule)
}
fn entries(dir:&Path)->impl Iterator<Item=PathBuf>{
 let list=if real_dir(dir){fs::read_dir(dir).ok()}else{None};
 list.into_iter().flatten().take(MAX_ENTRIES).filter_map(Result::ok).map(|e|e.path())
}
pub fn scan(steam_roots:&[PathBuf], epic_dir:Option<&Path>)->Scan{
 let mut roots=Vec::new();
 let mut out=Scan::default();
 let mut visited=0;
 for root in steam_roots.iter().filter(|root|real_dir(root)).take(MAX_ROOTS){
   roots.push(root.clone());
   if let Some(v)=real_dir(&root.join("steamapps")).then(||read(&root.join("steamapps/libraryfolders.vdf"))).flatten().and_then(|s|kv(&s)){
     if let Some(Kv::Map(m))=v.get("libraryfolders"){
       roots.extend(m.iter().filter(|(k,_)|k.bytes().all(|b|b.is_ascii_digit())).filter_map(|(_,v)|
          v.get("path").and_then(Kv::text).or_else(||v.text()).map(PathBuf::from)).take(MAX_ROOTS));
     }
   }
 }
 for root in &mut roots {
    *root=PathBuf::from(root.to_string_lossy().replace('/',"\\"));
 }
 roots.sort_by_key(|p|p.to_string_lossy().to_ascii_lowercase());
 roots.dedup_by(|a,b|a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy()));
 for library in roots.into_iter().take(MAX_ROOTS){
   for path in entries(&library.join("steamapps")){
     if out.rules.len()>=MAX_RULES{break;}
     let Some(id)=path.file_name().and_then(|s|s.to_str()).and_then(|s|s.strip_prefix("appmanifest_")).and_then(|s|s.strip_suffix(".acf")) else{continue};
     if id.is_empty() || !id.bytes().all(|b|b.is_ascii_digit()){continue;}
     if visited>=MAX_MANIFESTS{break;}
     visited+=1;
     if let Some(rule)=read(&path).and_then(|s|steam_rule(&s,&library,id)){out.steam+=1;out.rules.push(rule);}
     else{out.skipped+=1;}
   }
 }
 if let Some(dir)=epic_dir{
   for path in entries(dir).filter(|p|p.extension().is_some_and(|e|e.eq_ignore_ascii_case("item"))){
     if out.rules.len()>=MAX_RULES{break;}
     if visited>=MAX_MANIFESTS{break;}
     visited+=1;
     if let Some(rule)=read(&path).and_then(|s|epic_rule(&s)){out.epic+=1;out.rules.push(rule);}
     else{out.skipped+=1;}
   }
 }
 out.rules.sort();out.rules.dedup();out
}
pub fn cache_json(scan:&Scan)->Value{
 json!({"steam":scan.steam,"epic":scan.epic,"skipped":scan.skipped,
 "rules":scan.rules.iter().map(|r|json!({"root":r.root,"names":r.names})).collect::<Vec<_>>()})
}
pub fn load_cache(path:&Path)->Vec<Rule>{
 let Some(doc)=read(path).and_then(|s|json_obj(&s)) else{return vec![]};
 doc["rules"].as_array().into_iter().flatten().take(MAX_RULES).filter_map(|r|{
   let root=Path::new(r["root"].as_str()?);
   if !clean_path(root){return None;}
   let names=r["names"].as_array()?.iter().take(4).filter_map(Value::as_str)
       .filter(|s| s.len()<1024).map(str::to_owned).collect();
   Some(Rule{root:root.to_str()?.into(),names})
 }).collect()
}
pub fn counts(path:&Path)->Value{
 let data=read(path).and_then(|s|json_obj(&s)).unwrap_or(Value::Null);
 json!({"steam":data["steam"].as_u64().unwrap_or_default(),
 "epic":data["epic"].as_u64().unwrap_or_default(),"skipped":data["skipped"].as_u64().unwrap_or_default()})
}
/// Only well-known titles may be shared. Raw names from manifests or the manual
/// list never leave native code. The server also checks the enumerated titles.
pub fn share_title(path: &str, rules: &[Rule]) -> Option<&'static str> {
 let path=path.replace('/',"\\").to_ascii_lowercase();
 let exe=base(&path);
 let title=match exe {
   "overwatch.exe" => "Overwatch",
   "diablo iv.exe" => "Diablo IV",
   "wow.exe" => "World of Warcraft",
   "wowclassic.exe" => "World of Warcraft Classic",
   "sc2_x64.exe" if path.contains(r"\starcraft ii\versions\base") => "StarCraft II",
   "valorant-win64-shipping.exe" if path.ends_with(r"\shootergame\binaries\win64\valorant-win64-shipping.exe") => "VALORANT",
   "league of legends.exe" if path.ends_with(r"\game\league of legends.exe") => "League of Legends",
   "lor.exe" if path.ends_with(r"\live\game\lor.exe") => "Legends of Runeterra",
   "lion.exe" if path.ends_with(r"\2xko\live\lion.exe") => "2XKO",
   "tftclient-win64-shipping.exe" if path.ends_with(r"\tft\binaries\win64\tftclient-win64-shipping.exe") => "Teamfight Tactics",
   "cod.exe" | "cod22-cod.exe" | "cod25-cod.exe" if path.split('\\').any(|p|matches!(p,"call of duty"|"call of duty hq")) => "Call of Duty",
   "cs2.exe" if path.ends_with(r"\game\bin\win64\cs2.exe") && matches(&path,&[],&[],rules) => "Counter-Strike 2",
   "dota2.exe" if path.ends_with(r"\game\bin\win64\dota2.exe") && matches(&path,&[],&[],rules) => "Dota 2",
   "fortniteclient-win64-shipping.exe" if matches(&path,&[],&[],rules) => "Fortnite",
   _=>return None
 };
 Some(title)
}

pub fn matches(path:&str,manual:&[String], excluded:&[String],rules:&[Rule])->bool{
 let path=path.replace('/',"\\").to_ascii_lowercase();
 let exe=base(&path);
 if helper(exe) || !exe.ends_with(".exe") || excluded.iter().any(|n|n.eq_ignore_ascii_case(exe)){return false;}
 if manual.iter().any(|n|n.eq_ignore_ascii_case(exe)){return true;}
 let built_in=match exe {
   "overwatch.exe" | "diablo iv.exe" | "wow.exe" | "wowclassic.exe" => true,
   "sc2_x64.exe" => path.contains(r"\starcraft ii\versions\base"),
   "valorant-win64-shipping.exe" => path.ends_with(r"\shootergame\binaries\win64\valorant-win64-shipping.exe"),
   "league of legends.exe" => path.ends_with(r"\game\league of legends.exe"),
   "lor.exe" => path.ends_with(r"\live\game\lor.exe"),
   "lion.exe" => path.ends_with(r"\2xko\live\lion.exe"),
   "tftclient-win64-shipping.exe" => path.ends_with(r"\tft\binaries\win64\tftclient-win64-shipping.exe"),
   "cod.exe" | "cod22-cod.exe" | "cod25-cod.exe" => path.split('\\').any(|p|matches!(p,"call of duty"|"call of duty hq")),
   _=>false
 };
 if built_in{return true;}
 rules.iter().any(|rule|{
   let Some(suffix)=path.strip_prefix(&rule.root).filter(|s|s.starts_with('\\')) else{return false;};
   rule.names.iter().any(|n|{
     if n.starts_with('\\'){suffix==n}
     else if n.ends_with(".exe"){exe==n}
     else { let stem=exe.trim_end_matches(".exe").trim_end_matches("-win64-shipping");
       display_guess(stem).is_some_and(|guess|guess==*n) }
   })
 })
}

#[cfg(test)]
mod tests {
 use super::*;
 use std::time::{SystemTime,UNIX_EPOCH};
 fn doc(id:&str,name:&str,folder:&str,state:u32)->String{
   format!(r#""AppState" {{ "appid" "{id}" "name" "{name}" "installdir" "{folder}" "StateFlags" "{state}" }}"#)
 }
 fn text(p:&Path)->String{p.to_string_lossy().into_owned()}
 #[test]
 fn games_manual_scan_reads_only_manifest_fixtures_and_uses_cache() {
   let seq=SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
   let fixture=std::env::temp_dir().join(format!("squadhub-games-{}-{seq}",std::process::id()));
   let steam=fixture.join("Local Steam");
   let library=fixture.join("第二 Steam library");
   let epic=fixture.join("epic");
   for dir in [steam.join("steamapps"),library.join("steamapps"),epic.clone()]{fs::create_dir_all(dir).unwrap();}
   let escaped=text(&library).replace('\\',"\\\\");
   fs::write(steam.join("steamapps/libraryfolders.vdf"),format!("\u{feff}// header\n\"libraryfolders\" {{ \"1\" {{ \"path\" \"{escaped}\" \"apps\" {{ \"730\" \"1\" }} }} }}")).unwrap();
   let acf=library.join("steamapps/appmanifest_730.acf");
   fs::write(&acf,doc("730","Counter-Strike 2","Counter Strike",4)).unwrap();
   fs::write(library.join("steamapps/appmanifest_164.acf"),doc("164","Pending","Pending",2)).unwrap();
   fs::write(library.join("steamapps/appmanifest_165.acf"),doc("165","Bad parent","..",4)).unwrap();
   fs::write(library.join("steamapps/appmanifest_166.acf"),doc("166","DemoGame","Demo Game",4)).unwrap();
   let install=fixture.join("TestEpicGame");
   fs::write(epic.join("fixture.item"),json!({"InstallLocation":install,"LaunchExecutable":"Binaries/Win64/TestEpicGame.exe"}).to_string()).unwrap();
   fs::write(epic.join("pending.item"),json!({"InstallLocation":install,"LaunchExecutable":"TestEpicGame.exe","bIsIncompleteInstall":true}).to_string()).unwrap();
   fs::write(epic.join("escape.item"),json!({"InstallLocation":install,"LaunchExecutable":"../Arbitrary.exe"}).to_string()).unwrap();
   fs::write(epic.join("network.item"),json!({"InstallLocation":r"\\host\mapped","LaunchExecutable":"Game.exe"}).to_string()).unwrap();
   let full=text(&library.join("steamapps/common/Counter Strike/game/bin/win64/CS2.EXE"));
   let demo=text(&library.join("steamapps/common/Demo Game/bin/DemoGame-Win64-Shipping.exe"));
   let e=text(&install.join("Binaries/Win64/TestEpicGame.exe"));
   let lookalike=text(&library.join("steamapps/common/Counter Strike Spinoff/game/bin/win64/cs2.exe"));
   let fortnite=epic_rule(&json!({"InstallLocation":install,"AppName":"Fortnite",
      "LaunchExecutable":"FortniteGame/Binaries/Win64/FortniteLauncher.exe"}).to_string()).unwrap();
   let fortnite_rules=[fortnite];
   assert!(matches(&text(&install.join("FortniteGame/Binaries/Win64/FortniteClient-Win64-Shipping.exe")),&[],&[],&fortnite_rules));
   assert!(!matches(&text(&install.join("FortniteGame/Binaries/Win64/FortniteLauncher.exe")),&[],&[],&fortnite_rules));
   let cache=fixture.join("game-catalog.json");
   assert!(!matches(&full,&[],&[],&load_cache(&cache)));
   let result=scan(&[steam.clone()],Some(&epic));
   assert_eq!((result.steam,result.epic,result.skipped),(2,1,5));
   fs::write(&cache,cache_json(&result).to_string()).unwrap();
   let rules=load_cache(&cache);
   assert!(matches(&full,&[],&[],&rules));
   assert!(matches(&demo,&[],&[],&rules));
   assert!(matches(&e,&[],&[],&rules));
   assert!(!matches(&lookalike,&[],&[],&rules));
   assert!(!matches(&text(&install.join("Different/TestEpicGame.exe")),&[],&[],&rules));
   assert!(!matches(&full,&["cs2.exe".into()],&["CS2.exe".into()],&rules));
   fs::write(&acf,doc("730","Counter-Strike 2","MovedGame",4)).unwrap();
   assert!(matches(&full,&[],&[],&load_cache(&cache)));
   let rescanned=scan(&[steam],Some(&epic));
   assert!(!matches(&full,&[],&[],&rescanned.rules));
   assert!(matches(&text(&library.join("steamapps/common/MovedGame/CS2.EXE")),&[],&[],&rescanned.rules));
   assert!(!counts(&cache).to_string().contains("Local Steam"));
 }
 #[test]
 fn games_builtin_only_detects_game_processes_and_exclusion_wins(){
  for path in [
    r"D:\Riot\VALORANT\live\ShooterGame\Binaries\Win64\VALORANT-Win64-Shipping.exe",
    r"D:\Riot\League of Legends\Game\League of Legends.exe", r"D:\Riot\LoR\Live\Game\LoR.exe",
    r"D:\Riot\2XKO\Live\Lion.exe",r"D:\World of Warcraft\_retail_\WoW.exe",
    r"D:\Overwatch\_retail_\Overwatch.exe",r"D:\Call of Duty\_retail_\Cod.exe",
    r"D:\Call of Duty HQ\cod25\cod25-cod.exe"
  ]{
    assert!(matches(path,&[],&[],&[]),"{path}");
    assert!(!matches(path,&[],&[base(path).to_string()],&[]));
  }
  for path in [r"D:\Misc\cod.exe",r"D:\Misc\Lion.exe",r"D:\Riot\RiotClientServices.exe",
    r"D:\Riot\LeagueClient.exe",r"D:\Riot\VALORANT.exe",r"D:\Battle.net\Agent.exe",
    r"D:\Battle.net\Overwatch Launcher.exe",r"D:\Tools\LosslessScaling.exe",
    r"D:\Tools\wallpaper64.exe"]{
    assert!(!matches(path,&[],&[],&[]),"{path}");
  }
  assert!(matches(r"C:\Unknown\Hand Picked.exe",&["Hand Picked.exe".into()],&[],&[]));
 }
}

#[test]
fn games_shared_titles_are_canonical_and_ignore_manual_guesses() {
 let canonical: Vec<String> = serde_json::from_str(include_str!("../../server/game_titles.json")).unwrap();
 for (path,title) in [
   (r"D:\Games\Overwatch\Overwatch.exe","Overwatch"),
   (r"D:\Games\VALORANT\ShooterGame\Binaries\Win64\VALORANT-Win64-Shipping.exe","VALORANT"),
   (r"D:\Games\Call of Duty HQ\cod25\cod25-cod.exe","Call of Duty"),
   (r"D:\Games\StarCraft II\Versions\Base123\SC2_x64.exe","StarCraft II"),
 ] {
   assert_eq!(share_title(path,&[]),Some(title));
   assert!(canonical.iter().any(|n|n==title));
 }
 let file=r"D:\My Secret Folder\Custom Client.exe";
 assert!(matches(file,&["Custom Client.exe".into()],&[],&[]));
 assert_eq!(share_title(file,&[]),None);
 assert_eq!(share_title(r"D:\Riot\RiotClientServices.exe",&[]),None);
 assert_eq!(share_title(r"D:\Tools\cod.exe",&[]),None);
}
