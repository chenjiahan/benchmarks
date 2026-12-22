from pathlib import Path
def before(path,key,extra):
    p=Path('crates')/path
    s=p.read_text()
    assert s.count(key)==1,key
    p.write_text(s.replace(key,extra+'\n'+key))
def mark(i):
    return '    unsafe { unsafe extern "C" { fn dashboard_mark(phase:usize); } dashboard_mark('+str(i)+'); }'
before('rolldown_ecmascript/src/ecma_ast/mod.rs','  pub fn source(&self)', '''
  pub fn bench_arena(&self) -> (usize,usize) {
    let a=&self.program.borrow_owner().allocator;
    (a.used_bytes(),a.capacity())
  }
''')
before('rolldown/src/bundle/bundle.rs','    let link_start = self.plugin_driver.build_timings.start();',mark(1))
p='rolldown/src/stages/generate_stage/mod.rs'
before(p,'    self.plugin_driver.render_start(self.options).await?;',mark(2))
before(p,'    let printed_modules = self.finalize_modules(','''
    let mut stats=(0usize,0usize,0usize);
    for a in ast_table.iter().flatten() {
      let (used,capacity)=a.bench_arena();
      stats.0+=1; stats.1+=used; stats.2+=capacity;
    }
    eprintln!("ARENAS {} {} {}",stats.0,stats.1,stats.2);
'''+mark(3))
before(p,'    if node_require_ref.is_some() {',mark(4)+'''
    // Diagnostic only. Have each Rayon worker collect its own freed pages.
    if std::env::var_os("BENCH_COLLECT").is_some() {
      unsafe extern "C" { fn mi_collect(force:bool); fn mi_arenas_purge(); }
      rayon::broadcast(|_| unsafe { mi_collect(true); });
      unsafe {mi_arenas_purge();}
    }
'''+mark(5))
p='rolldown/src/stages/generate_stage/render_chunk_to_assets.rs'
before(p,'    let minifier =',mark(6))
before(p,'    let assets = finalize_assets(',mark(7))
