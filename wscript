import json
#
# This file is the default set of rules to compile a Pebble application.
#
# Feel free to customize this to your needs.
#
import os.path
from waflib.TaskGen import after_method, before_method, feature

top = '.'
out = 'build'


def options(ctx):
    ctx.load('pebble_sdk')


def configure(ctx):
    """
    This method is used to configure your build. ctx.load(`pebble_sdk`) automatically configures
    a build for each valid platform in `targetPlatforms`. Platform-specific configuration: add your
    change after calling ctx.load('pebble_sdk') and make sure to set the correct environment first.
    Universal configuration: add your change prior to calling ctx.load('pebble_sdk').
    """
    ctx.load('pebble_sdk')
    # Link-time optimisation: the watch app's code lives in RAM, so a smaller
    # binary means more heap for photos, especially on 64 KB watches. The
    # optimisations switched off make the code bigger, so keep the size flags.
    size_flags = ['-fno-reorder-blocks', '-fno-optimize-sibling-calls', '-fno-caller-saves',
                  '-fno-tree-dominator-opts', '-fno-partial-inlining']
    for platform in ctx.env.TARGET_PLATFORMS:
        env = ctx.all_envs[platform]
        env.append_value('CFLAGS', ['-flto'] + size_flags)
        # Keep the app header symbol: LTO would otherwise drop it and the app
        # would not install.
        env.append_value('LINKFLAGS', ['-flto', '-flto-partition=one', '-Os', '-Wl,-u,__pbl_app_info'])


@feature('js')
@after_method('process_js')
@before_method('make_pbl_bundle')
def omit_js_source_maps_from_app_bundle(task_gen):
    task_gen.js = [node for node in getattr(task_gen, 'js', [])
                   if not node.name.endswith('.js.map')]


def build(ctx):
    ctx.load('pebble_sdk')

    # Build the sync UI under the existing Pebblegram identity. The separate
    # Lab manifest remains available for offline testing.
    saved = ctx.env
    binaries = []
    for platform in saved.TARGET_PLATFORMS:
        ctx.env = ctx.all_envs[platform]
        ctx.set_group(platform)
        elf = ctx.env.BUILD_DIR + '/pebble-app.elf'
        sources = ctx.path.ant_glob('prototype/src/c/*.c')
        if platform in ('emery', 'gabbro'):
            sources += ctx.path.ant_glob('src/c/voice*.c')
        ctx.pbl_build(source=sources, includes=['src/c'], target=elf, bin_type='app')
        binaries.append({'platform': platform, 'app_elf': elf})
    ctx.env = saved
    ctx.set_group('bundle')
    login = ctx.bldnode.make_node('js/lab_login.js')
    login.parent.mkdir()
    login.write('module.exports = ' + json.dumps(ctx.path.find_resource('src/pkjs/config.html').read()) + ';')
    js = ctx.path.ant_glob(['prototype/src/pkjs/**/*.js', 'src/pkjs/**/*.js'],
                           excl=['src/pkjs/index.js', 'prototype/src/pkjs/simulat*.js'])
    ctx.pbl_bundle(binaries=binaries, js=js + [login], js_entry_file='prototype/src/pkjs/index.js')
