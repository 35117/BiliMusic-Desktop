package app.bilimusic.plugins

import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.net.Uri
import android.webkit.WebResourceResponse
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.InputStream

/** Two processes in the application share access to this page-scoped socket in private storage. */
internal class PluginPageSocket(private val path: String) {
    fun asset(url: Uri): WebResourceResponse? {
        val socket = LocalSocket()
        var transferred = false
        return try {
            socket.connectToPage()
            socket.send(ASSET, url.toString())
            val input = DataInputStream(BufferedInputStream(socket.inputStream))
            val headerLength = input.readInt()
            if (headerLength !in 1..MAX_RESPONSE_HEADER) return null
            val bytes = ByteArray(headerLength)
            input.readFully(bytes)
            val header = JSONObject(String(bytes, Charsets.UTF_8))
            val length = header.getInt("length")
            if (length !in 0..MAX_RESOURCE_BYTES) return null
            val headers = header.getJSONObject("headers")
            val responseHeaders = headers.keys().asSequence().associateWith(headers::getString)
            val type = header.getString("contentType").substringBefore(';')
            val response = WebResourceResponse(
                type, header.optString("encoding").ifEmpty { null }, 200, "OK", responseHeaders,
                ResourceStream(socket, input, length),
            )
            transferred = true
            response
        } catch (_: Exception) {
            null
        } finally {
            if (!transferred) runCatching { socket.close() }
        }
    }

    fun message(message: String) = notify(MESSAGE, message)

    fun ready() = notify(READY, "")

    fun lost() = notify(LOST, "")

    private fun notify(operation: Int, value: String) {
        runCatching {
            LocalSocket().use { socket ->
                socket.connectToPage()
                socket.send(operation, value)
            }
        }
    }

    private fun LocalSocket.connectToPage() {
        connect(LocalSocketAddress(path, LocalSocketAddress.Namespace.FILESYSTEM))
        soTimeout = REQUEST_TIMEOUT_MS
    }

    private fun LocalSocket.send(operation: Int, value: String) {
        val bytes = value.toByteArray(Charsets.UTF_8)
        require(bytes.size <= if (operation == ASSET) MAX_URL_BYTES else PluginDocument.PAGE_MESSAGE_LIMIT)
        val output = DataOutputStream(outputStream)
        output.writeByte(operation)
        output.writeInt(bytes.size)
        output.write(bytes)
        output.flush()
    }

    private class ResourceStream(
        private val socket: LocalSocket,
        private val input: DataInputStream,
        length: Int,
    ) : InputStream() {
        private var remaining = length

        override fun read(): Int {
            if (remaining == 0) return -1
            return input.readUnsignedByte().also { remaining-- }
        }

        override fun read(bytes: ByteArray, offset: Int, count: Int): Int {
            if (count == 0) return 0
            if (remaining == 0) return -1
            return input.read(bytes, offset, minOf(count, remaining)).also {
                if (it < 0) throw EOFException("Incomplete plugin resource")
                remaining -= it
            }
        }

        override fun available(): Int = minOf(input.available(), remaining)

        override fun close() = socket.close()
    }

    private companion object {
        const val ASSET = 0
        const val MESSAGE = 1
        const val READY = 2
        const val LOST = 3
        const val MAX_URL_BYTES = 2048
        const val MAX_RESPONSE_HEADER = 4096
        const val MAX_RESOURCE_BYTES = 16 * 1024 * 1024
        const val REQUEST_TIMEOUT_MS = 2000
    }
}
