package app.bilimusic.player

import android.app.Activity
import android.content.res.Configuration
import android.os.Looper
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.deser.std.StdDelegatingDeserializer
import com.fasterxml.jackson.databind.module.SimpleModule
import com.fasterxml.jackson.databind.util.StdConverter
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28, 29], manifest = Config.NONE, qualifiers = "notnight")
class PlayerSystemThemeTest {
    @Test fun readsSystemThemeAtStartupAndEmitsSubsequentNightModeChanges() {
        val controller = Robolectric.buildActivity(Activity::class.java).setup()
        val activity = controller.get()
        val plugin = PlayerPlugin(activity)
        val themes = mutableListOf<String>()
        val mapper = ObjectMapper()
        val channel =
            object : StdConverter<Long, Channel>() {
                override fun convert(id: Long): Channel = Channel(id, { themes.add(JSONObject(it).getString("theme")) }, mapper)
            }
        mapper.registerModule(SimpleModule().addDeserializer(Channel::class.java, StdDelegatingDeserializer(channel)))
        val invoke = Invoke(1, "register_listener", 2, 3, { _, _ -> }, """{"event":"system-theme","handler":4}""", mapper)
        plugin.register_listener(invoke)
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(emptyList<String>(), themes)
        assertEquals("light", readTheme(plugin, mapper))

        val configuration = Configuration(activity.resources.configuration)
        configuration.uiMode = Configuration.UI_MODE_TYPE_CAR or Configuration.UI_MODE_NIGHT_YES
        plugin.onConfigurationChanged(configuration)
        configuration.uiMode = Configuration.UI_MODE_TYPE_CAR or Configuration.UI_MODE_NIGHT_UNDEFINED
        plugin.onConfigurationChanged(configuration)
        configuration.uiMode = Configuration.UI_MODE_TYPE_CAR or Configuration.UI_MODE_NIGHT_NO
        plugin.onConfigurationChanged(configuration)

        assertEquals(listOf("dark", "light"), themes)
        controller.destroy()
    }

    @Test fun readsDarkSystemThemeAtStartup() {
        RuntimeEnvironment.setQualifiers("+night")
        val controller = Robolectric.buildActivity(Activity::class.java).setup()
        assertEquals("dark", readTheme(PlayerPlugin(controller.get()), ObjectMapper()))
        controller.destroy()
    }

    private fun readTheme(
        plugin: PlayerPlugin,
        mapper: ObjectMapper,
    ): String? {
        var theme: String? = null
        val invoke =
            Invoke(1, "control", 2, 3, { callback, data ->
                assertEquals(2L, callback)
                theme = JSONObject(data).getString("theme")
            }, """{"action":"systemTheme"}""", mapper)
        plugin.control(invoke)
        shadowOf(Looper.getMainLooper()).idle()
        return theme
    }
}
