package com.cit.smartattendance

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.google.android.material.button.MaterialButton
import com.google.android.material.textfield.TextInputEditText
import org.json.JSONArray
import org.json.JSONObject

/** Launcher: if the user already logged in once, go straight to their dashboard. */
class SplashActivity : BaseActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val target = when {
            !Prefs.isLoggedIn && !Prefs.onboarded -> WelcomeActivity::class.java
            !Prefs.isLoggedIn -> LoginActivity::class.java
            Prefs.role == "faculty" -> FacultyHomeActivity::class.java
            else -> StudentHomeActivity::class.java
        }
        startActivity(Intent(this, target))
        finish()
    }
}

/** Student sign-up: details + face enrolment (with liveness). */
class StudentSignupActivity : BaseActivity() {
    private var faceEmbeddings: JSONArray? = null

    private val faceLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val json = result.data?.getStringExtra(FaceCaptureActivity.EXTRA_EMBEDDINGS)
            if (json != null) {
                faceEmbeddings = JSONArray(json)
                findViewById<TextView>(R.id.faceStatus).apply {
                    text = "Face captured successfully. You can now create your account."
                    setTextColor(ContextCompat.getColor(this@StudentSignupActivity, R.color.status_present))
                }
                findViewById<MaterialButton>(R.id.btnCaptureFace).text = "Capture again"
                findViewById<MaterialButton>(R.id.btnCreate).apply { isEnabled = true; animate().alpha(1f).setDuration(300).start() }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_student_signup)
        signupHeader("Student sign up", "Create your\n", "account")
        findViewById<MaterialButton>(R.id.btnCaptureFace).setOnClickListener {
            faceLauncher.launch(Intent(this, FaceCaptureActivity::class.java).putExtra(FaceCaptureActivity.EXTRA_MODE, FaceCaptureActivity.MODE_ENROLL))
        }
        findViewById<MaterialButton>(R.id.btnCreate).apply { pressScale(); if (!isEnabled) alpha = 0.5f; setOnClickListener { submit() } }
    }

    private fun text(id: Int) = findViewById<TextInputEditText>(id).text?.toString()?.trim().orEmpty()

    private fun submit() {
        val name = text(R.id.nameInput)
        val reg = text(R.id.regInput)
        val dept = text(R.id.deptInput)
        val section = text(R.id.sectionInput)
        val pass = findViewById<TextInputEditText>(R.id.passwordInput).text?.toString().orEmpty()
        val confirm = findViewById<TextInputEditText>(R.id.confirmInput).text?.toString().orEmpty()
        when {
            name.length < 2 -> return toast("Enter your full name")
            reg.length < 3 -> return toast("Enter your register number")
            dept.isEmpty() -> return toast("Enter your department")
            section.isEmpty() -> return toast("Enter your section")
            pass.length < 6 -> return toast("Password must be at least 6 characters")
            pass != confirm -> return toast("Passwords do not match")
            faceEmbeddings == null -> return toast("Capture your face first")
        }
        val btn = findViewById<MaterialButton>(R.id.btnCreate)
        btn.isEnabled = false
        launchApi(findViewById(R.id.progress)) {
            try {
                val res = Api.post("/api/auth/signup/student", JSONObject()
                    .put("name", name).put("registerNo", reg).put("department", dept).put("section", section)
                    .put("password", pass).put("faceEmbeddings", faceEmbeddings)
                    .put("deviceHash", DeviceId.get(this)))
                Prefs.saveLogin(res)
                goTo(StudentHomeActivity::class.java, clearTask = true)
            } finally {
                btn.isEnabled = true
            }
        }
    }
}

/** Faculty sign-up (needs the faculty signup code configured on the server). */
class FacultySignupActivity : BaseActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_faculty_signup)
        signupHeader("Faculty sign up", "Join as\n", "faculty")
        findViewById<MaterialButton>(R.id.btnCreate).apply { pressScale(); if (!isEnabled) alpha = 0.5f; setOnClickListener { submit() } }
    }

    private fun text(id: Int) = findViewById<TextInputEditText>(id).text?.toString()?.trim().orEmpty()

    private fun submit() {
        val name = text(R.id.nameInput)
        val email = text(R.id.emailInput)
        val dept = text(R.id.deptInput)
        val section = text(R.id.sectionInput)
        val code = text(R.id.codeInput)
        val pass = findViewById<TextInputEditText>(R.id.passwordInput).text?.toString().orEmpty()
        val confirm = findViewById<TextInputEditText>(R.id.confirmInput).text?.toString().orEmpty()
        when {
            name.length < 2 -> return toast("Enter your full name")
            !android.util.Patterns.EMAIL_ADDRESS.matcher(email).matches() -> return toast("Enter a valid email")
            dept.isEmpty() -> return toast("Enter your department")
            section.isEmpty() -> return toast("Enter the class / section you handle")
            pass.length < 6 -> return toast("Password must be at least 6 characters")
            pass != confirm -> return toast("Passwords do not match")
            code.isEmpty() -> return toast("Enter the faculty signup code")
        }
        val btn = findViewById<MaterialButton>(R.id.btnCreate)
        btn.isEnabled = false
        launchApi(findViewById(R.id.progress)) {
            try {
                val res = Api.post("/api/auth/signup/faculty", JSONObject()
                    .put("name", name).put("email", email).put("department", dept).put("section", section)
                    .put("password", pass).put("facultyCode", code)
                    .put("deviceHash", DeviceId.get(this)))
                Prefs.saveLogin(res)
                goTo(FacultyHomeActivity::class.java, clearTask = true)
            } finally {
                btn.isEnabled = true
            }
        }
    }
}
