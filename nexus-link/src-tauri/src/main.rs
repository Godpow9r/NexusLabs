// Nexus Link — Windows entry point.
//
// All application logic lives in the library target (`lib.rs`), as Tauri expects.
// This file only sets the Windows subsystem flag and calls `nexus_link_lib::run()`.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    nexus_link_lib::run()
}
