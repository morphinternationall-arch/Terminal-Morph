// Evita que se abra una consola extra en Windows en modo release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    terminal_morph_lib::run()
}
